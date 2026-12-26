import { and, asc, count, desc, eq, isNotNull, lte, ne } from "drizzle-orm";
import {
  AGENT_MEMORIES_MAX,
  AGENT_MEMORY_MAX_CHARS,
  AGENTS_MAX,
  AgentDraftSchema,
  AgentToolSchema,
  PRIVILEGED_AGENT_TOOLS,
  type Agent,
  type AgentDraft,
  type AgentInput,
  type AgentMemory,
  type AgentTool,
  type UpdateAgentRequest,
} from "@pexveth/api-contracts";
import { createId } from "@pexveth/shared-utils";
import { AppError } from "../../core/errors";
import type { Database } from "../../database/client";
import { agentMemories, agents } from "../../database/schema";
import { CHAT_TOOLS, ToolInputError, type ChatTool } from "../chat/tools";
import type { BrowserService } from "../browser/service";
import type { ConnectionService } from "../connections/service";
import type { McpService } from "../extensions/mcp/service";
import type { ChatRouter } from "../../providers/router";
import { recordDeletion } from "../sync/service";
import { computerTool } from "./computer-tool";
import { AgentDesk, notebookTools, reminderTool } from "./desk";
import { weatherTool, wikipediaTool } from "./look-up";
import { delegateTeamTool, teamTool } from "./team";

export type AgentRow = typeof agents.$inferSelect;
const HOUR_MS = 3_600_000;

function toAgent(row: AgentRow): Agent {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    icon: row.icon as Agent["icon"],
    color: row.color as Agent["color"],
    modelRef: row.modelRef,
    tools: row.tools as Agent["tools"],
    starters: row.starters,
    routine:
      row.routinePrompt && row.routineEveryHours && row.routineNextAt
        ? { prompt: row.routinePrompt, everyHours: row.routineEveryHours, nextAt: row.routineNextAt.toISOString() }
        : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toColumns({ routine, ...fields }: UpdateAgentRequest) {
  if (routine === undefined) return fields;
  return {
    ...fields,
    routinePrompt: routine?.prompt ?? null,
    routineEveryHours: routine?.everyHours ?? null,
    routineNextAt: routine ? new Date(routine.nextAt) : null,
  };
}

/**
 * The first slot after `now`. Runs missed while the engine was off collapse into one.
 * shortcut: fixed-length hours, so a daily routine shifts by an hour across DST; store a time zone if that matters.
 */
export function nextRun(from: Date, everyHours: number, now: Date): Date {
  const step = everyHours * HOUR_MS;
  return new Date(from.getTime() + (Math.floor(Math.max(0, now.getTime() - from.getTime()) / step) + 1) * step);
}

const DRAFT_TOOLS = AgentToolSchema.options.filter((t) => !PRIVILEGED_AGENT_TOOLS.includes(t));

export const DRAFT_PROMPT = `You design personal AI agents. From the user's idea, reply with ONE JSON object and nothing else:
{"name": short memorable name (max 40 characters), "description": one sentence, "instructions": 80-250 words addressed to the agent as "you": its role, personality and tone, how it works step by step, what it must never do, "icon": one of ${AgentDraftSchema.shape.icon.unwrap().options.join("|")}, "color": one of ${AgentDraftSchema.shape.color.unwrap().options.join("|")}, "tools": the useful subset of ${JSON.stringify(DRAFT_TOOLS)} (notebook keeps documents, team asks the user's other agents, fetch_url opens web pages), "starters": 3 or 4 short messages the user might send first}`;

/** The agent in a model's reply, or null if it isn't usable. Text around the JSON is tolerated. */
export function parseDraft(text: string): AgentDraft | null {
  try {
    const parsed = AgentDraftSchema.safeParse(JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export class AgentService {
  readonly desk: AgentDesk;

  constructor(
    private readonly db: Database,
    private readonly mcp: McpService,
    private readonly connections: ConnectionService,
    private readonly browser: BrowserService,
  ) {
    this.desk = new AgentDesk(db);
  }

  async list(ownerId: string): Promise<Agent[]> {
    return (await this.db.select().from(agents).where(eq(agents.ownerId, ownerId)).orderBy(desc(agents.updatedAt))).map(toAgent);
  }

  async require(ownerId: string, id: string): Promise<AgentRow> {
    const [row] = await this.db
      .select()
      .from(agents)
      .where(and(eq(agents.id, id), eq(agents.ownerId, ownerId)));
    if (!row) throw new AppError("not_found", "Agent not found");
    return row;
  }

  async create(ownerId: string, input: AgentInput): Promise<Agent> {
    const [{ n }] = (await this.db.select({ n: count() }).from(agents).where(eq(agents.ownerId, ownerId))) as [{ n: number }];
    if (Number(n) >= AGENTS_MAX) throw new AppError("conflict", `You can have at most ${AGENTS_MAX} agents`);
    const [row] = await this.db
      .insert(agents)
      .values({ ...input, ...toColumns(input), id: createId("agent"), ownerId })
      .returning();
    if (!row) throw new AppError("internal_error", "Could not create the agent");
    return toAgent(row);
  }

  async update(ownerId: string, id: string, patch: UpdateAgentRequest): Promise<Agent> {
    const [row] = await this.db
      .update(agents)
      .set({ ...toColumns(patch), updatedAt: new Date() })
      .where(and(eq(agents.id, id), eq(agents.ownerId, ownerId)))
      .returning();
    if (!row) throw new AppError("not_found", "Agent not found");
    return toAgent(row);
  }

  /** Its chats stay, as ordinary chats. */
  async remove(ownerId: string, id: string): Promise<void> {
    await this.require(ownerId, id);
    await this.db.delete(agents).where(eq(agents.id, id));
    await recordDeletion(this.db, ownerId, "agent", id);
  }

  async memories(ownerId: string, id: string): Promise<AgentMemory[]> {
    await this.require(ownerId, id);
    const rows = await this.db.select().from(agentMemories).where(eq(agentMemories.agentId, id)).orderBy(asc(agentMemories.createdAt));
    return rows.map((m) => ({ id: m.id, content: m.content, createdAt: m.createdAt.toISOString() }));
  }

  async forget(ownerId: string, id: string, memoryId: string): Promise<void> {
    await this.require(ownerId, id);
    const gone = await this.db
      .delete(agentMemories)
      .where(and(eq(agentMemories.id, memoryId), eq(agentMemories.agentId, id)))
      .returning({ id: agentMemories.id });
    if (gone.length === 0) throw new AppError("not_found", "Memory not found");
    await recordDeletion(this.db, ownerId, "memory", memoryId);
  }

  /** Only the tools chosen for this agent. Approval rules are the tools' own and can't be relaxed here. */
  async toolset(agent: AgentRow, use: { router: ChatRouter; allowPaid: boolean; computer?: boolean; sees?: boolean }): Promise<ChatTool[]> {
    const has = (tool: AgentTool) => agent.tools.includes(tool);
    const team = has("team") || has("delegate_team")
      ? await this.db
          .select()
          .from(agents)
          .where(and(eq(agents.ownerId, agent.ownerId), ne(agents.id, agent.id)))
          .orderBy(desc(agents.updatedAt))
      : [];
    return [
      ...CHAT_TOOLS.filter((t) => agent.tools.includes(t.definition.name)),
      ...(has("memory") ? this.memoryTools(agent.id, agent.ownerId) : []),
      ...(has("notebook") ? notebookTools(this.db, agent.id) : []),
      ...(has("reminders") ? [reminderTool(this.db, agent.id)] : []),
      ...(has("email") ? await this.connections.emailTools(agent.ownerId) : []),
      ...(has("calendar") ? await this.connections.calendarTools(agent.ownerId) : []),
      ...(has("wikipedia") ? [wikipediaTool] : []),
      ...(has("weather") ? [weatherTool] : []),
      ...(team.length && has("team") ? [teamTool(this.db, team, use.router, use.allowPaid)] : []),
      ...(team.length && (has("delegate_team") || has("team")) ? [delegateTeamTool(this.db, team, use.router, use.allowPaid)] : []),
      ...(has("computer") && use.computer ? [computerTool(use.sees ?? false)] : []),
      ...(has("browser") ? await this.browser.tools(agent.ownerId) : []),
      ...(has("mcp") ? await this.mcp.chatTools(agent.ownerId) : []),
    ];
  }

  /** Takes the due routines and moves each to its next slot first, so a crash or a second engine can't run one twice. */
  async claimDue(now: Date): Promise<AgentRow[]> {
    const due = await this.db
      .select()
      .from(agents)
      .where(and(isNotNull(agents.routineNextAt), lte(agents.routineNextAt, now)));
    const claimed: AgentRow[] = [];
    for (const a of due) {
      const [row] = await this.db
        .update(agents)
        .set({ routineNextAt: nextRun(a.routineNextAt!, a.routineEveryHours!, now) })
        .where(and(eq(agents.id, a.id), eq(agents.routineNextAt, a.routineNextAt!)))
        .returning();
      if (row) claimed.push(row);
    }
    return claimed;
  }

  private memoryTools(agentId: string, ownerId: string): ChatTool[] {
    const text = (args: Record<string, unknown>) => {
      const value = typeof args.text === "string" ? args.text.replace(/\s+/g, " ").trim() : "";
      if (!value || value.length > AGENT_MEMORY_MAX_CHARS) throw new ToolInputError(`text: 1 to ${AGENT_MEMORY_MAX_CHARS} characters`);
      return value;
    };
    const parameters = { type: "object", properties: { text: { type: "string" } }, required: ["text"] };
    return [
      {
        definition: { name: "remember", description: "Save one lasting fact about the user for future chats: a preference, goal or plan. Never save passwords or keys.", parameters },
        approval: false,
        describe: (a) => `Remember “${String(a.text ?? "")}”`,
        run: async (args) => {
          const content = text(args);
          const rows = await this.db.select({ content: agentMemories.content }).from(agentMemories).where(eq(agentMemories.agentId, agentId));
          if (rows.some((r) => r.content === content)) return "Already remembered.";
          if (rows.length >= AGENT_MEMORIES_MAX) throw new ToolInputError("Memory is full. Forget something first.");
          await this.db.insert(agentMemories).values({ id: createId("agentMemory"), agentId, content });
          return `Remembered: ${content}`;
        },
      },
      {
        definition: { name: "forget", description: "Delete a remembered fact. Pass its exact text.", parameters },
        approval: false,
        describe: (a) => `Forget “${String(a.text ?? "")}”`,
        run: async (args) => {
          const gone = await this.db
            .delete(agentMemories)
            .where(and(eq(agentMemories.agentId, agentId), eq(agentMemories.content, text(args))))
            .returning({ id: agentMemories.id });
          if (gone.length === 0) throw new ToolInputError("Nothing with that exact text is remembered.");
          for (const g of gone) await recordDeletion(this.db, ownerId, "memory", g.id);
          return "Forgotten.";
        },
      },
    ];
  }
}
