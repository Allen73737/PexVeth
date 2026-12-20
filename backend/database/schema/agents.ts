import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./identity";

/** A personal agent the user made (D-018): personality, tools, memory and an optional routine. */
export const agents = pgTable(
  "agents",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    instructions: text("instructions").notNull(),
    icon: text("icon").notNull(),
    color: text("color").notNull(),
    modelRef: text("model_ref").notNull().default("auto"),
    tools: jsonb("tools").$type<string[]>().notNull().default([]),
    starters: jsonb("starters").$type<string[]>().notNull().default([]),
    /** All three routine columns are set together, or all null. */
    routinePrompt: text("routine_prompt"),
    routineEveryHours: integer("routine_every_hours"),
    routineNextAt: timestamp("routine_next_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("agents_owner_idx").on(t.ownerId), index("agents_routine_idx").on(t.routineNextAt)],
);

/** One thing an agent remembers about its user. Visible and deletable in the agent editor. */
export const agentMemories = pgTable(
  "agent_memories",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("agent_memories_agent_idx").on(t.agentId)],
);

/** A document in an agent's notebook. */
export const agentNotes = pgTable(
  "agent_notes",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    content: text("content").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("agent_notes_title_idx").on(t.agentId, t.title)],
);

/** A one-off reminder. The row is deleted when it is delivered or cancelled. */
export const agentReminders = pgTable(
  "agent_reminders",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("agent_reminders_agent_idx").on(t.agentId)],
);
