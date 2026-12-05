import { and, asc, count, eq } from "drizzle-orm";
import {
  MCP_MAX_SERVERS,
  type CreateMcpServerRequest,
  type McpServer,
  type McpServerTestResponse,
  type UpdateMcpServerRequest,
} from "@pexveth/api-contracts";
import { createId } from "@pexveth/shared-utils";
import { AppError } from "../../../core/errors";
import type { Database } from "../../../database/client";
import { mcpServers } from "../../../database/schema";
import { ToolInputError, type ChatTool } from "../../chat/tools";
import { McpClient, McpError, validateLaunch, type McpClientOptions, type McpToolInfo } from "./client";

type Row = typeof mcpServers.$inferSelect;
const IDLE_MS = 10 * 60_000;
const DESCRIPTION_MAX = 1_000;

function toServer(row: Row): McpServer {
  return {
    id: row.id,
    name: row.name,
    command: row.command,
    args: row.args,
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** `mcp__<server>__<tool>`, limited to what every provider accepts in a tool name. */
export function mcpToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool.replace(/[^A-Za-z0-9_-]/g, "_")}`.slice(0, 64);
}

interface Connection {
  client: McpClient;
  launch: string;
  tools: McpToolInfo[];
  idle: NodeJS.Timeout | null;
}

/**
 * Local MCP servers (D-017). A server starts the first time its tools are needed, stays up while
 * in use, and stops after 10 idle minutes, when disabled, edited or deleted, and on shutdown.
 * Every MCP tool needs the user's approval for each call.
 */
export class McpService {
  private connections = new Map<string, Connection>();
  private starting = new Map<string, Promise<Connection>>();

  constructor(
    private readonly db: Database,
    readonly enabled: boolean,
    private readonly clientOptions: McpClientOptions = {},
  ) {}

  private requireEnabled(): void {
    if (!this.enabled) throw new AppError("forbidden", "MCP servers can only run in the PexVeth desktop app");
  }

  async list(ownerId: string): Promise<McpServer[]> {
    const rows = await this.db.select().from(mcpServers).where(eq(mcpServers.ownerId, ownerId)).orderBy(asc(mcpServers.name));
    return rows.map(toServer);
  }

  async create(ownerId: string, input: CreateMcpServerRequest): Promise<McpServer> {
    this.requireEnabled();
    const args = input.args ?? [];
    const invalid = validateLaunch(input.command, args);
    if (invalid) throw new AppError("validation_failed", invalid);
    const [{ n }] = (await this.db.select({ n: count() }).from(mcpServers).where(eq(mcpServers.ownerId, ownerId))) as [{ n: number }];
    if (Number(n) >= MCP_MAX_SERVERS) throw new AppError("conflict", `You can add at most ${MCP_MAX_SERVERS} MCP servers`);
    const clash = await this.db
      .select({ id: mcpServers.id })
      .from(mcpServers)
      .where(and(eq(mcpServers.ownerId, ownerId), eq(mcpServers.name, input.name)));
    if (clash.length) throw new AppError("conflict", `An MCP server named "${input.name}" already exists`);
    const [row] = await this.db
      .insert(mcpServers)
      .values({ id: createId("mcpServer"), ownerId, name: input.name, command: input.command, args })
      .returning();
    if (!row) throw new AppError("internal_error", "Could not add the MCP server");
    return toServer(row);
  }

  async update(ownerId: string, id: string, patch: UpdateMcpServerRequest): Promise<McpServer> {
    this.requireEnabled();
    const current = await this.get(ownerId, id);
    const invalid = validateLaunch(patch.command ?? current.command, patch.args ?? current.args);
    if (invalid) throw new AppError("validation_failed", invalid);
    const [row] = await this.db
      .update(mcpServers)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(mcpServers.id, id), eq(mcpServers.ownerId, ownerId)))
      .returning();
    if (!row) throw new AppError("not_found", "MCP server not found");
    this.stop(id);
    return toServer(row);
  }

  async remove(ownerId: string, id: string): Promise<void> {
    const deleted = await this.db
      .delete(mcpServers)
      .where(and(eq(mcpServers.id, id), eq(mcpServers.ownerId, ownerId)))
      .returning({ id: mcpServers.id });
    if (deleted.length === 0) throw new AppError("not_found", "MCP server not found");
    this.stop(id);
  }

  /** Start the server (if needed) and list its tools, reporting problems instead of throwing. */
  async test(ownerId: string, id: string): Promise<McpServerTestResponse> {
    this.requireEnabled();
    const server = await this.get(ownerId, id);
    try {
      const conn = await this.connect(server);
      return { ok: true, serverName: conn.client.serverName || undefined, tools: conn.tools.map((t) => ({ name: t.name, description: t.description })) };
    } catch (err) {
      return { ok: false, tools: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Chat tools from the user's enabled servers. A server that fails to start is skipped (its
   * tools just aren't offered); the error is visible from Test on the Extensions page.
   */
  async chatTools(ownerId: string): Promise<ChatTool[]> {
    if (!this.enabled) return [];
    const servers = (await this.list(ownerId)).filter((s) => s.enabled);
    const lists = await Promise.all(
      servers.map(async (s) => {
        try {
          const conn = await this.connect(s);
          return conn.tools.map((t) => this.toChatTool(s, t));
        } catch {
          return [];
        }
      }),
    );
    return lists.flat();
  }

  /** Stop every server (engine shutdown). */
  closeAll(): void {
    for (const id of [...this.connections.keys()]) this.stop(id);
  }

  private async get(ownerId: string, id: string): Promise<McpServer> {
    const [row] = await this.db
      .select()
      .from(mcpServers)
      .where(and(eq(mcpServers.id, id), eq(mcpServers.ownerId, ownerId)));
    if (!row) throw new AppError("not_found", "MCP server not found");
    return toServer(row);
  }

  private toChatTool(server: McpServer, tool: McpToolInfo): ChatTool {
    const description = `[MCP server "${server.name}"] ${tool.description || tool.name}`.slice(0, DESCRIPTION_MAX);
    return {
      definition: { name: mcpToolName(server.name, tool.name), description, parameters: tool.inputSchema },
      // Third-party code: the user approves every call.
      approval: true,
      describe: (args) => {
        const shown = JSON.stringify(args);
        return `${server.name} → ${tool.name}${shown && shown !== "{}" ? ` ${shown.length > 160 ? `${shown.slice(0, 160)}…` : shown}` : ""}`;
      },
      run: async (args) => {
        const conn = await this.connect(server);
        this.touch(server.id);
        try {
          return await conn.client.callTool(tool.name, args);
        } catch (err) {
          if (err instanceof McpError) throw new ToolInputError(err.kind === "tool" ? err.message : `MCP server "${server.name}": ${err.message}`);
          throw err;
        }
      },
    };
  }

  private async connect(server: McpServer): Promise<Connection> {
    const launch = JSON.stringify([server.command, server.args]);
    const existing = this.connections.get(server.id);
    if (existing && existing.client.running && existing.launch === launch) {
      this.touch(server.id);
      return existing;
    }
    if (existing) this.stop(server.id);
    const inflight = this.starting.get(server.id);
    if (inflight) return inflight;
    const start = (async () => {
      const client = new McpClient(server.command, server.args, this.clientOptions);
      try {
        await client.start();
        const tools = await client.listTools();
        const conn: Connection = { client, launch, tools, idle: null };
        this.connections.set(server.id, conn);
        this.touch(server.id);
        return conn;
      } catch (err) {
        client.close();
        throw err;
      }
    })();
    this.starting.set(server.id, start);
    try {
      return await start;
    } finally {
      this.starting.delete(server.id);
    }
  }

  private touch(id: string): void {
    const conn = this.connections.get(id);
    if (!conn) return;
    if (conn.idle) clearTimeout(conn.idle);
    conn.idle = setTimeout(() => this.stop(id), IDLE_MS);
    conn.idle.unref();
  }

  private stop(id: string): void {
    const conn = this.connections.get(id);
    if (!conn) return;
    if (conn.idle) clearTimeout(conn.idle);
    conn.client.close();
    this.connections.delete(id);
  }
}
