import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./identity";

/** A user's reusable prompt template with `{{variables}}`. */
export const skills = pgTable(
  "skills",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    template: text("template").notNull(),
    useCount: integer("use_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("skills_owner_idx").on(t.ownerId, t.updatedAt.desc())],
);
