import { index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { MeetingLine } from "@pexveth/api-contracts";
import { conversations } from "./chat";
import { users } from "./identity";

/** What was said in a meeting, and the notes made from it (D-052). The sound itself is never stored. */
export const meetings = pgTable(
  "meetings",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    lines: jsonb("lines").$type<MeetingLine[]>().notNull().default([]),
    notes: text("notes").notNull().default(""),
    /** The chat about it, once one was started. */
    conversationId: text("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("meetings_owner_idx").on(t.ownerId)],
);
