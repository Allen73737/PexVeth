import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./identity";

/** An email account, calendar or GitHub token the user connected (D-026). The sign-in is sealed (core/vault.ts). */
export const connections = pgTable(
  "connections",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["email", "calendar", "github"] }).notNull(),
    name: text("name").notNull(),
    /** Shown in lists: the email address, or the calendar's site. Never the secret address. */
    detail: text("detail").notNull(),
    secret: text("secret").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("connections_owner_idx").on(t.ownerId)],
);
