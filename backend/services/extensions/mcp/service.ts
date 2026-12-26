import { and, asc, count, eq } from "drizzle-orm";
import {
  MCP_MAX_SERVERS,
  type CreateMcpServerRequest,
  type McpOffers,
  type McpServer,
  type McpServerTestResponse,
  type UpdateMcpServerRequest,
} from "@pexveth/api-contracts";
import { createId } from "@pexveth/shared-utils";
import { AppError } from "../../../core/errors";
import type { Database } from "../../../database/client";
import { mcpServers } from "../../../database/schema";
import { ToolInputError, type ChatTool } from "../../chat/tools";
import type { Vault } from "../../../core/vault";
import { McpClient, McpError, validateLaunch, type McpClientOptions, type McpToolInfo } from "./client";
import { McpHttpClient, validateUrl } from "./http-client";

type Row = typeof mcpServers.$inferSelect;
const IDLE_MS = 10 * 60_000;
const DESCRIPTION_MAX = 1_000;
/** What fits in one message next to the user's own words. */
const TEXT_MAX = 150_000;

function toServer(row: Row): McpServer {
  return {
    id: row.id,
    name: row.name,
    transport: row.transport,
    command: row.command,
    args: row.args,
    secretNames: row.secretNames,
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** `mcp__<server>__<tool>`, limited to what every provider accepts in a tool name. */
export function mcpToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool.replace(/[^A-Za-z0-9_-]/g, "_")}`.slice(0, 64);
}

const problemWith = (s: { transport: McpServer["transport"]; command: string; args: string[] }) => (s.transport === "http" ? validateUrl(s.command) : validateLaunch(s.command, s.args));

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
    private readonly vault: Vault,
    private readonly clientOptions: McpClientOptions = {},
  ) {}

  private open(row: Pick<Row, "id" | "secrets">): Record<string, string> {
    if (!row.secrets) return {};
    const plain = this.vault.open(row.secrets, row.id);
    if (plain === null) throw new McpError("The saved keys for this server can't be read on this PC. Enter them again.", "spawn");
    return JSON.parse(plain) as Record<string, string>;
  }

  /** The columns after applying a change; keys that aren't mentioned stay as they are. */
  private seal(row: Pick<Row, "id" | "secrets">, change: Record<string, string | null>) {
    let current: Record<string, string> = {};
    try {
      current = this.open(row);
    } catch {
      // Unreadable keys are replaced by the new ones.
    }
    const next = Object.fromEntries(Object.entries({ ...current, ...change }).filter((e): e is [string, string] => e[1] !== null));
    const secretNames = Object.keys(next).sort();
    return { secretNames, secrets: secretNames.length ? this.vault.seal(JSON.stringify(next), row.id) : null };
  }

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
    const transport = input.transport ?? "stdio";
    const invalid = problemWith({ transport, command: input.command, args });
    if (invalid) throw new AppError("validation_failed", invalid);
    const [{ n }] = (await this.db.select({ n: count() }).from(mcpServers).where(eq(mcpServers.ownerId, ownerId))) as [{ n: number }];
    if (Number(n) >= MCP_MAX_SERVERS) throw new AppError("conflict", `You can add at most ${MCP_MAX_SERVERS} MCP servers`);
    const clash = await this.db
      .select({ id: mcpServers.id })
      .from(mcpServers)
      .where(and(eq(mcpServers.ownerId, ownerId), eq(mcpServers.name, input.name)));
    if (clash.length) throw new AppError("conflict", `An MCP server named "${input.name}" already exists`);
    const id = createId("mcpServer");
    const [row] = await this.db
      .insert(mcpServers)
      .values({ id, ownerId, name: input.name, transport, command: input.command, args: transport === "http" ? [] : args, ...this.seal({ id, secrets: null }, input.secrets ?? {}) })
      .returning();
    if (!row) throw new AppError("internal_error", "Could not add the MCP server");
    return toServer(row);
  }

  async update(ownerId: string, id: string, patch: UpdateMcpServerRequest): Promise<McpServer> {
    this.requireEnabled();
    const current = await this.get(ownerId, id);
    const { secrets, ...fields } = patch;
    const invalid = problemWith({ transport: current.transport, command: fields.command ?? current.command, args: fields.args ?? current.args });
    if (invalid) throw new AppError("validation_failed", invalid);
    // A saved key belongs to the address it was entered for; a new address must not receive it.
    const moved = current.transport === "http" && fields.command !== undefined && new URL(fields.command).origin !== new URL(current.command).origin;
    const keys = secrets || moved ? this.seal({ id, secrets: moved ? null : current.secrets }, secrets ?? {}) : {};
    const [row] = await this.db
      .update(mcpServers)
      .set({ ...fields, ...keys, updatedAt: new Date() })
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
    const servers = await this.db
      .select()
      .from(mcpServers)
      .where(and(eq(mcpServers.ownerId, ownerId), eq(mcpServers.enabled, true)))
      .orderBy(asc(mcpServers.name));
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

  /** What the user can bring into a chat from each enabled server. One that doesn't answer says why. */
  async offers(ownerId: string): Promise<McpOffers> {
    if (!this.enabled) return [];
    const servers = await this.db
      .select()
      .from(mcpServers)
      .where(and(eq(mcpServers.ownerId, ownerId), eq(mcpServers.enabled, true)))
      .orderBy(asc(mcpServers.name));
    return Promise.all(
      servers.map(async (s) => {
        const { id, name } = s;
        try {
          const { client } = await this.connect(s);
          const [resources, prompts] = await Promise.all([client.listResources(), client.listPrompts()]);
          return { id, name, resources, prompts };
        } catch (err) {
          return { id, name, resources: [], prompts: [], error: err instanceof Error ? err.message : String(err) };
        }
      }),
    );
  }

  /** Text the user picked from a server. They see it before it is sent, so it needs no further approval. */
  async text(ownerId: string, id: string, get: (client: McpClient) => Promise<string>): Promise<{ text: string; shortened: boolean }> {
    this.requireEnabled();
    const server = await this.get(ownerId, id);
    if (!server.enabled) throw new AppError("conflict", "This MCP server is turned off");
    try {
      const text = await get((await this.connect(server)).client);
      return { text: text.slice(0, TEXT_MAX), shortened: text.length > TEXT_MAX };
    } catch (err) {
      if (err instanceof McpError) throw new AppError("validation_failed", `${server.name}: ${err.message}`);
      throw err;
    }
  }

  /** Stop every server (engine shutdown). */
  closeAll(): void {
    for (const id of [...this.connections.keys()]) this.stop(id);
  }

  private async get(ownerId: string, id: string): Promise<Row> {
    const [row] = await this.db
      .select()
      .from(mcpServers)
      .where(and(eq(mcpServers.id, id), eq(mcpServers.ownerId, ownerId)));
    if (!row) throw new AppError("not_found", "MCP server not found");
    return row;
  }

  private toChatTool(server: Row, tool: McpToolInfo): ChatTool {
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

  private async connect(server: Row): Promise<Connection> {
    const launch = JSON.stringify([server.command, server.args, server.secrets]);
    const existing = this.connections.get(server.id);
    if (existing && existing.client.running && existing.launch === launch) {
      this.touch(server.id);
      return existing;
    }
    if (existing) this.stop(server.id);
    const inflight = this.starting.get(server.id);
    if (inflight) return inflight;
    const start = (async () => {
      const keys = this.open(server);
      const client =
        server.transport === "http" ? new McpHttpClient(server.command, keys, this.clientOptions) : new McpClient(server.command, server.args, this.clientOptions, keys);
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
