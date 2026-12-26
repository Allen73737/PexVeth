import { boolean, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./identity";
import { agents } from "./agents";
import { projects } from "./projects";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const conversations = pgTable(
  "conversations",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    /** Per-conversation system instructions. */
    instructions: text("instructions"),
    /** Last model used (`provider:model`), so reopening keeps the user's choice. */
    modelRef: text("model_ref"),
    pinned: boolean("pinned").notNull().default(false),
    /** Deleting a project keeps its chats; they just leave the project. */
    projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
    /** The personal agent this chat is with. Deleting the agent leaves an ordinary chat. */
    agentId: text("agent_id").references(() => agents.id, { onDelete: "set null" }),
    folder: text("folder"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** Optimistic concurrency and sync cursor; bumped on every change. */
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("conversations_owner_updated_idx").on(t.ownerId, t.updatedAt.desc()),
    index("conversations_project_idx").on(t.projectId),
  ],
);

export interface StoredToolCall {
  id: string;
  name: string;
  arguments: string;
  needsApproval: boolean;
  summary?: string | undefined;
}

export interface RouteTrailEntry {
  model: string;
  reason: "selected" | "fallback";
  error?: string;
}

export const messages = pgTable(
  "messages",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["system", "user", "assistant", "tool"] }).notNull(),
    content: text("content").notNull(),
    /** Thinking / reasoning trace emitted before or alongside the answer. */
    reasoning: text("reasoning"),
    /** Model that produced an assistant message (`provider:model`). */
    modelRef: text("model_ref"),
    /** Every model tried for this answer, in order, including fallbacks. */
    routedVia: jsonb("routed_via").$type<RouteTrailEntry[]>(),
    /** `awaiting_approval`: the assistant called a tool that needs the user's yes or no (agent mode). */
    status: text("status", { enum: ["complete", "cancelled", "error", "awaiting_approval"] }).notNull().default("complete"),
    errorCode: text("error_code"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    usageSource: text("usage_source", { enum: ["provider_reported", "estimated"] }),
    latencyMs: integer("latency_ms"),
    /** Assistant messages that called tools (agent mode). */
    toolCalls: jsonb("tool_calls").$type<StoredToolCall[]>(),
    /** Images attached to a user message, as data: URLs. */
    images: jsonb("images").$type<string[]>(),
    /** Tool result messages: which call they answer, and the tool's name. */
    toolCallId: text("tool_call_id"),
    toolName: text("tool_name"),
    /** Pages a researched answer cites. */
    citations: jsonb("citations").$type<{ n: number; title: string; url: string }[]>(),
    createdAt: createdAt(),
  },
  (t) => [index("messages_conversation_created_idx").on(t.conversationId, t.createdAt)],
);
