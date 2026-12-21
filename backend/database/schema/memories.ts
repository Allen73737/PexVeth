import { boolean, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./identity";

/** Universal cross-model memory vault: preferences, stack, goals and facts shared across every provider. */
export const userMemories = pgTable(
  "user_memories",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    category: text("category", { enum: ["preference", "stack", "goal", "fact", "style"] }).notNull().default("fact"),
    content: text("content").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("user_memories_owner_idx").on(t.ownerId)],
);
