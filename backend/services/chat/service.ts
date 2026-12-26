import { and, asc, desc, eq, exists, gte, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { COMPUTER_TOOL, type ConversationDetail, type ConversationSummary, type StoredMessage, type UpdateConversationRequest } from "@pexveth/api-contracts";
import { createId } from "@pexveth/shared-utils";
import { AppError } from "../../core/errors";
import type { Database } from "../../database/client";
import { agents, conversations, messages, projectDocuments, projects, type RouteTrailEntry, type StoredToolCall } from "../../database/schema";
import { personaOf } from "../agents/persona";
import { recordDeletion } from "../sync/service";
import { excerptsMessage, selectExcerpts } from "../project-management/retrieval";
import type { SemanticIndex } from "../project-management/semantic";
import type { ChatMessage } from "@pexveth/shared-schemas";

type ConversationRow = typeof conversations.$inferSelect;
type MessageRow = typeof messages.$inferSelect;

export const DEFAULT_TITLE = "New chat";
const MAX_HISTORY_MESSAGES = 200;

/** First line of the first message, trimmed to a readable title. */
export function deriveTitle(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= 60) return line || DEFAULT_TITLE;
  const cut = line.slice(0, 60);
  const space = cut.lastIndexOf(" ");
  return `${(space > 30 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Escape LIKE wildcards so user text matches literally (Postgres' default escape is backslash). */
export function likePattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** About `radius` characters either side of the first case-insensitive match, on one line. */
export function snippetAround(text: string, query: string, radius = 60): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const at = flat.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return flat.slice(0, radius * 2);
  const start = Math.max(0, at - radius);
  const end = Math.min(flat.length, at + query.length + radius);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

function toSummary(row: ConversationRow): ConversationSummary {
  return {
    id: row.id,
    title: row.title,
    modelRef: row.modelRef,
    pinned: row.pinned,
    projectId: row.projectId,
    agentId: row.agentId,
    folder: row.folder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toMessage(row: MessageRow): StoredMessage {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    reasoning: row.reasoning ?? null,
    modelRef: row.modelRef,
    status: row.status,
    errorCode: row.errorCode,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    latencyMs: row.latencyMs,
    toolCalls: row.toolCalls ?? null,
    images: row.images ?? null,
    toolCallId: row.toolCallId,
    toolName: row.toolName,
    citations: row.citations ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface AssistantRecord {
  content: string;
  reasoning?: string | null;
  modelRef: string | null;
  routedVia: RouteTrailEntry[];
  status: "complete" | "cancelled" | "error" | "awaiting_approval";
  errorCode: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  usageSource: "provider_reported" | "estimated" | null;
  latencyMs: number;
  toolCalls?: StoredToolCall[] | null;
  citations?: { n: number; title: string; url: string }[] | null;
}

export class ConversationService {
  constructor(
    private readonly db: Database,
    private readonly semantic?: SemanticIndex,
  ) {}

  /** Throws not_found unless the project exists and belongs to `ownerId`. */
  private async assertProject(ownerId: string, projectId: string): Promise<void> {
    const [row] = await this.db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)))
      .limit(1);
    if (!row) throw new AppError("not_found", "Project not found");
  }

  async list(ownerId: string, query?: string, projectId?: string): Promise<ConversationSummary[]> {
    const q = query?.trim();
    if (q) return this.search(ownerId, q);
    const rows = await this.db
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.ownerId, ownerId),
          isNull(conversations.archivedAt),
          projectId ? eq(conversations.projectId, projectId) : undefined,
        ),
      )
      .orderBy(desc(conversations.pinned), desc(conversations.updatedAt))
      .limit(500);
    return rows.map(toSummary);
  }

  /** Conversations whose title or any message contains `query` (case-insensitive), newest first. */
  private async search(ownerId: string, query: string): Promise<ConversationSummary[]> {
    const pattern = likePattern(query);
    const rows = await this.db
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.ownerId, ownerId),
          isNull(conversations.archivedAt),
          or(
            ilike(conversations.title, pattern),
            exists(
              this.db
                .select({ one: sql`1` })
                .from(messages)
                .where(and(eq(messages.conversationId, conversations.id), ilike(messages.content, pattern))),
            ),
          ),
        ),
      )
      .orderBy(desc(conversations.updatedAt))
      .limit(50);
    if (rows.length === 0) return [];
    const hits = await this.db
      .select({ conversationId: messages.conversationId, content: messages.content })
      .from(messages)
      .where(and(inArray(messages.conversationId, rows.map((r) => r.id)), ilike(messages.content, pattern)))
      .orderBy(asc(messages.createdAt));
    const first = new Map<string, string>();
    for (const h of hits) if (!first.has(h.conversationId)) first.set(h.conversationId, h.content);
    return rows.map((row) => {
      const text = first.get(row.id);
      return { ...toSummary(row), snippet: text ? snippetAround(text, query) : null };
    });
  }

  async create(
    ownerId: string,
    input: { title?: string; modelRef?: string; projectId?: string; agentId?: string; seed?: { user: string; assistant: string; modelRef: string } },
  ): Promise<ConversationSummary> {
    if (input.projectId) await this.assertProject(ownerId, input.projectId);
    if (input.agentId) {
      const [agent] = await this.db.select({ id: agents.id }).from(agents).where(and(eq(agents.id, input.agentId), eq(agents.ownerId, ownerId)));
      if (!agent) throw new AppError("not_found", "Agent not found");
    }
    if (input.seed) {
      const summary = await this.create(ownerId, {
        title: input.title ?? deriveTitle(input.seed.user),
        modelRef: input.seed.modelRef,
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.agentId ? { agentId: input.agentId } : {}),
      });
      const userId = createId("message");
      await this.db.insert(messages).values({ id: userId, conversationId: summary.id, role: "user", content: input.seed.user });
      // A separate statement keeps created_at strictly after the user message.
      await this.db.insert(messages).values({
        id: createId("message"),
        conversationId: summary.id,
        role: "assistant",
        content: input.seed.assistant,
        modelRef: input.seed.modelRef,
        createdAt: new Date(Date.now() + 1),
      });
      return summary;
    }
    const [row] = await this.db
      .insert(conversations)
      .values({
        id: createId("conversation"),
        ownerId,
        title: input.title ?? DEFAULT_TITLE,
        modelRef: input.modelRef ?? null,
        projectId: input.projectId ?? null,
        agentId: input.agentId ?? null,
      })
      .returning();
    if (!row) throw new AppError("internal_error", "Could not create the conversation");
    return toSummary(row);
  }

  async get(ownerId: string, id: string): Promise<ConversationDetail> {
    const row = await this.require(ownerId, id);
    const rows = await this.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, id))
      .orderBy(asc(messages.createdAt), asc(messages.id));
    return { conversation: { ...toSummary(row), instructions: row.instructions }, messages: rows.map(toMessage) };
  }

  async update(ownerId: string, id: string, patch: UpdateConversationRequest): Promise<ConversationSummary> {
    await this.require(ownerId, id);
    if (patch.projectId) await this.assertProject(ownerId, patch.projectId);
    const [row] = await this.db
      .update(conversations)
      .set({
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
        ...(patch.instructions !== undefined ? { instructions: patch.instructions } : {}),
        ...(patch.modelRef !== undefined ? { modelRef: patch.modelRef } : {}),
        ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
        ...(patch.folder !== undefined ? { folder: patch.folder } : {}),
        // Filing a chat is not activity, so it keeps its place in the list.
        ...(Object.keys(patch).every((k) => k === "folder") ? {} : { updatedAt: new Date() }),
        version: sql`${conversations.version} + 1`,
      })
      .where(and(eq(conversations.id, id), eq(conversations.ownerId, ownerId)))
      .returning();
    if (!row) throw new AppError("not_found", "Conversation not found");
    return toSummary(row);
  }

  async renameFolder(ownerId: string, from: string, to: string | null): Promise<void> {
    const moved = await this.db
      .update(conversations)
      .set({ folder: to, version: sql`${conversations.version} + 1` })
      .where(and(eq(conversations.ownerId, ownerId), eq(conversations.folder, from)))
      .returning({ id: conversations.id });
    if (moved.length === 0) throw new AppError("not_found", "Folder not found");
  }

  async remove(ownerId: string, id: string): Promise<void> {
    const deleted = await this.db
      .delete(conversations)
      .where(and(eq(conversations.id, id), eq(conversations.ownerId, ownerId)))
      .returning({ id: conversations.id });
    if (deleted.length === 0) throw new AppError("not_found", "Conversation not found");
    await recordDeletion(this.db, ownerId, "conversation", id);
  }

  /**
   * Stores the user's message (unless regenerating) and returns the history to send to the model.
   * Regenerating deletes the chosen assistant message and everything after it.
   */
  async prepareReply(
    ownerId: string,
    id: string,
    input: { content: string; modelRef: string; regenerateFrom?: string; editFrom?: string; images?: string[] },
  ): Promise<{ userMessageId: string | null; history: ChatMessage[]; sources: string[]; hasImages: boolean }> {
    const convo = await this.require(ownerId, id);
    let userMessageId: string | null = null;

    if (input.editFrom) {
      const [target] = await this.db
        .select()
        .from(messages)
        .where(and(eq(messages.id, input.editFrom), eq(messages.conversationId, id)))
        .limit(1);
      if (!target || target.role !== "user") throw new AppError("not_found", "Message to edit not found");
      await this.db.delete(messages).where(and(eq(messages.conversationId, id), gte(messages.createdAt, target.createdAt)));
      userMessageId = createId("message");
      await this.db.insert(messages).values({ id: userMessageId, conversationId: id, role: "user", content: input.content, ...(input.images?.length ? { images: input.images } : {}) });
    } else if (input.regenerateFrom) {
      const [target] = await this.db
        .select()
        .from(messages)
        .where(and(eq(messages.id, input.regenerateFrom), eq(messages.conversationId, id)))
        .limit(1);
      if (!target || target.role !== "assistant") throw new AppError("not_found", "Message to regenerate not found");
      await this.db.delete(messages).where(and(eq(messages.conversationId, id), gte(messages.createdAt, target.createdAt)));
    } else {
      userMessageId = createId("message");
      await this.db.insert(messages).values({ id: userMessageId, conversationId: id, role: "user", content: input.content, ...(input.images?.length ? { images: input.images } : {}) });
    }

    const isFirst = convo.title === DEFAULT_TITLE && !input.regenerateFrom;
    await this.db
      .update(conversations)
      .set({
        modelRef: input.modelRef,
        updatedAt: new Date(),
        version: sql`${conversations.version} + 1`,
        ...(isFirst ? { title: deriveTitle(input.content) } : {}),
      })
      .where(eq(conversations.id, id));

    const built = await this.buildHistory(convo);
    return { userMessageId, history: built.messages, sources: built.sources, hasImages: built.hasImages };
  }

  /**
   * What the model sees: stored messages (with tool calls and results), project and chat
   * instructions, and the project files most relevant to the latest user message.
   */
  async buildHistory(convo: ConversationRow): Promise<{ messages: ChatMessage[]; sources: string[]; hasImages: boolean }> {
    const id = convo.id;
    const rows = await this.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, id))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(MAX_HISTORY_MESSAGES);
    // Failed or cancelled-empty answers are not sent back to the model as context.
    const kept = rows.reverse().filter((m) => m.status === "complete" || (m.role === "assistant" && (m.content.length > 0 || m.toolCalls?.length)));
    // A tool call must be followed by its result; drop calls whose results are missing (e.g. a cancelled turn).
    const answered = new Set(kept.filter((m) => m.role === "tool" && m.toolCallId).map((m) => m.toolCallId!));
    // Screen readings are long and go stale at once; only the last two are worth sending again.
    const screens = kept.filter((m) => m.toolName === COMPUTER_TOOL).map((m) => m.id).slice(0, -2);
    const history: ChatMessage[] = [];
    for (const m of kept) {
      if (m.role === "tool") {
        if (m.toolCallId) history.push({ role: "tool", content: screens.includes(m.id) ? `${m.content.split("\n", 1)[0]}\n[Older screen left out]` : m.content, toolCallId: m.toolCallId });
        continue;
      }
      const calls = (m.toolCalls ?? []).filter((c) => answered.has(c.id));
      if (m.role === "assistant" && !m.content && calls.length === 0) continue;
      if (m.role === "user" && m.images?.length) {
        history.push({
          role: "user",
          content: [...(m.content ? [{ type: "text" as const, text: m.content }] : []), ...m.images.map((url) => ({ type: "image" as const, url }))],
        });
        continue;
      }
      history.push({
        role: m.role,
        content: m.content,
        ...(calls.length ? { toolCalls: calls.map(({ id: callId, name, arguments: args }) => ({ id: callId, name, arguments: args })) } : {}),
      });
    }
    if (convo.instructions?.trim()) history.unshift({ role: "system", content: convo.instructions });
    // Project instructions come first, so a chat's own instructions can refine them.
    let sources: string[] = [];
    if (convo.projectId) {
      const [project] = await this.db
        .select({ id: projects.id, name: projects.name, instructions: projects.instructions, embeddingModel: projects.embeddingModel })
        .from(projects)
        .where(eq(projects.id, convo.projectId))
        .limit(1);
      const docs = await this.db
        .select({ name: projectDocuments.name, kind: projectDocuments.kind, content: projectDocuments.content })
        .from(projectDocuments)
        .where(eq(projectDocuments.projectId, convo.projectId));
      const query = [...kept].reverse().find((m) => m.role === "user")?.content ?? "";
      let byMeaning: { name: string; ordinal: number }[] = [];
      if (project?.embeddingModel && this.semantic && docs.some((d) => d.kind === "file") && query.trim()) {
        // Keyword search still works if the model can't be reached.
        byMeaning = await this.semantic.rank(project.id, project.embeddingModel, query).catch(() => []);
      }
      const excerpts = project && docs.length ? selectExcerpts(query, docs, undefined, undefined, byMeaning) : [];
      if (excerpts.length && project) {
        history.unshift({ role: "system", content: excerptsMessage(project.name, excerpts) });
        sources = [...new Set(excerpts.map((e) => e.name))];
      }
      if (project?.instructions.trim()) {
        history.unshift({ role: "system", content: `Project "${project.name}" instructions:\n${project.instructions}` });
      }
    }
    if (convo.agentId) {
      const [agent] = await this.db.select().from(agents).where(eq(agents.id, convo.agentId));
      if (agent) {
        history.unshift({ role: "system", content: await personaOf(this.db, agent) });
      }
    }
    return { messages: history, sources, hasImages: kept.some((m) => m.role === "user" && !!m.images?.length) };
  }

  async saveAssistant(conversationId: string, id: string, record: AssistantRecord): Promise<void> {
    await this.db.insert(messages).values({ id, conversationId, role: "assistant", ...record });
    await this.db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversationId));
  }

  /** Store a tool's result (agent mode). Failures are stored as text the model can read, flagged with errorCode. */
  async saveToolResult(conversationId: string, result: { toolCallId: string; toolName: string; content: string; ok: boolean }): Promise<string> {
    const id = createId("message");
    await this.db.insert(messages).values({
      id,
      conversationId,
      role: "tool",
      content: result.content,
      toolCallId: result.toolCallId,
      toolName: result.toolName,
      status: "complete",
      errorCode: result.ok ? null : "tool_error",
    });
    return id;
  }

  async setMessageStatus(messageId: string, status: "complete" | "awaiting_approval"): Promise<void> {
    await this.db.update(messages).set({ status }).where(eq(messages.id, messageId));
  }

  /**
   * The reply waiting for tool approvals, if the conversation's last assistant message is paused.
   * Returns the calls that still have no result.
   */
  async pendingApproval(ownerId: string, id: string): Promise<{ convo: ConversationRow; messageId: string; open: StoredToolCall[] } | null> {
    const convo = await this.require(ownerId, id);
    const rows = await this.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, id))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(80);
    const paused = rows.find((m) => m.role === "assistant");
    if (!paused || paused.status !== "awaiting_approval") return null;
    // Only results after it count: some providers reuse the same call ids every turn.
    const answered = new Set(rows.slice(0, rows.indexOf(paused)).filter((m) => m.role === "tool").map((m) => m.toolCallId));
    return { convo, messageId: paused.id, open: (paused.toolCalls ?? []).filter((c) => !answered.has(c.id)) };
  }

  /**
   * A new conversation holding a copy of `id` up to and including `fromMessageId`, in the same
   * project. The original is untouched. Tool calls whose results fall after the cut are dropped.
   */
  async branch(ownerId: string, id: string, fromMessageId: string): Promise<ConversationSummary> {
    const convo = await this.require(ownerId, id);
    const rows = await this.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, id))
      .orderBy(asc(messages.createdAt), asc(messages.id));
    const cut = rows.findIndex((m) => m.id === fromMessageId);
    if (cut < 0) throw new AppError("not_found", "Message not found in this conversation");
    let copied = rows.slice(0, cut + 1);
    // Keep the tool results that belong to copied calls, so the branch is a valid history.
    const callIds = new Set(copied.flatMap((m) => (m.toolCalls ?? []).map((c) => c.id)));
    copied = [...copied, ...rows.slice(cut + 1).filter((m) => m.role === "tool" && m.toolCallId && callIds.has(m.toolCallId))];

    const [created] = await this.db
      .insert(conversations)
      .values({
        id: createId("conversation"),
        ownerId,
        title: `${convo.title.length > 180 ? convo.title.slice(0, 180) : convo.title} (branch)`,
        instructions: convo.instructions,
        modelRef: convo.modelRef,
        projectId: convo.projectId,
        agentId: convo.agentId,
        folder: convo.folder,
      })
      .returning();
    if (!created) throw new AppError("internal_error", "Could not create the branch");
    const base = Date.now();
    if (copied.length) {
      await this.db.insert(messages).values(
        copied.map(({ id: _old, conversationId: _c, createdAt: _t, ...m }, i) => ({
          ...m,
          id: createId("message"),
          conversationId: created.id,
          // Paused replies cannot be resumed in the copy; mark them finished.
          status: m.status === "awaiting_approval" ? ("complete" as const) : m.status,
          // Keep the original order exactly.
          createdAt: new Date(base + i),
        })),
      );
    }
    return toSummary(created);
  }

  /** Adds a request for a picture and the picture made for it. */
  async addPicture(ownerId: string, id: string, input: { prompt: string; image: string; modelRef: string; latencyMs: number; edited?: boolean }): Promise<void> {
    const convo = await this.require(ownerId, id);
    const at = Date.now();
    const common = { conversationId: id };
    await this.db.insert(messages).values([
      { ...common, id: createId("message"), role: "user", content: input.prompt, createdAt: new Date(at) },
      {
        ...common,
        id: createId("message"),
        role: "assistant",
        // Words as well, so a later text answer knows a picture was made.
        content: input.edited ? "Here is the changed picture." : "Here is the picture.",
        images: [input.image],
        modelRef: input.modelRef,
        latencyMs: input.latencyMs,
        createdAt: new Date(at + 1),
      },
    ]);
    await this.db
      .update(conversations)
      .set({ updatedAt: new Date(), version: sql`${conversations.version} + 1`, ...(convo.title === DEFAULT_TITLE ? { title: deriveTitle(input.prompt) } : {}) })
      .where(eq(conversations.id, id));
  }

  /** True if the user sent images in this conversation (so replies need a vision model). Pictures made here don't count. */
  async hasImages(ownerId: string, id: string): Promise<boolean> {
    await this.require(ownerId, id);
    const [row] = await this.db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.conversationId, id), eq(messages.role, "user"), sql`${messages.images} is not null`))
      .limit(1);
    return !!row;
  }

  async requireConversation(ownerId: string, id: string): Promise<ConversationRow> {
    return this.require(ownerId, id);
  }

  private async require(ownerId: string, id: string): Promise<ConversationRow> {
    const [row] = await this.db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, id), eq(conversations.ownerId, ownerId)))
      .limit(1);
    // Someone else's conversation looks exactly like a missing one.
    if (!row) throw new AppError("not_found", "Conversation not found");
    return row;
  }
}
