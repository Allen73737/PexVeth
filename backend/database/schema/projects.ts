import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./identity";

/** A user's project: a name, a description and instructions shared by its chats (M7). */
export const projects = pgTable(
  "projects",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    /** Prepended as a system message to every reply in the project's chats. */
    instructions: text("instructions").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("projects_owner_updated_idx").on(t.ownerId, t.updatedAt.desc())],
);
