import { jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./identity";

/** Where this user's PCs meet (D-029). The passphrase is sealed (core/vault.ts). */
export const syncSettings = pgTable("sync_settings", {
  ownerId: text("owner_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  folder: text("folder").notNull(),
  /** This PC's name for its own file. */
  device: text("device").notNull(),
  passphrase: text("passphrase").notNull(),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  lastError: text("last_error"),
  lastReport: jsonb("last_report").$type<{ devices: number; added: number; updated: number; deleted: number; unreadable: string[] }>(),
});

/** Something the user deleted, so another PC deletes it too instead of copying it back. */
export const deletions = pgTable(
  "deletions",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["conversation", "project", "agent", "skill", "memory", "note"] }).notNull(),
    entityId: text("entity_id").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.kind, t.entityId] })],
);
