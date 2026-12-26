import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import type { StudioSyncSnapshot, SyncCommandPayload } from "@pexveth/api-contracts";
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

/** Where backups go and how often (D-037). The passphrase is sealed (core/vault.ts). */
export const backupSettings = pgTable("backup_settings", {
  ownerId: text("owner_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  folder: text("folder").notNull(),
  passphrase: text("passphrase").notNull(),
  auto: boolean("auto").notNull().default(true),
  keep: integer("keep").notNull().default(14),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  lastError: text("last_error"),
});

/** Something the user deleted, so another PC deletes it too instead of copying it back. */
export const deletions = pgTable(
  "deletions",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["conversation", "project", "agent", "skill", "memory", "note", "userMemory"] }).notNull(),
    entityId: text("entity_id").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.kind, t.entityId] })],
);

/** Live workspace & Studio coding state per connected device, for instant phone/web continuation. */
export const deviceSessions = pgTable(
  "device_sessions",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deviceName: text("device_name").notNull(),
    platform: text("platform", { enum: ["windows", "android", "web"] }).notNull(),
    activeWorkspace: text("active_workspace").notNull().default("chat"),
    activeConversationId: text("active_conversation_id"),
    studioSnapshot: jsonb("studio_snapshot").$type<StudioSyncSnapshot | null>(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("device_sessions_owner_idx").on(t.ownerId)],
);

/** Short-lived, single-use pairing codes (stored as SHA-256 hash) for pairing a phone or browser. */
export const syncPairCodes = pgTable(
  "sync_pair_codes",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sync_pair_codes_owner_idx").on(t.ownerId)],
);

/** Remote continuation queue: coding prompts, file edits, or chat opens sent from phone/web to PC. */
export const syncCommands = pgTable(
  "sync_commands",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    targetDeviceId: text("target_device_id"),
    kind: text("kind", { enum: ["studio_prompt", "studio_edit", "open_chat"] }).notNull(),
    payload: jsonb("payload").$type<SyncCommandPayload>().notNull(),
    status: text("status", { enum: ["pending", "applied", "dismissed"] }).notNull().default("pending"),
    fromDevice: text("from_device").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    handledAt: timestamp("handled_at", { withTimezone: true }),
  },
  (t) => [index("sync_commands_owner_status_idx").on(t.ownerId, t.status)],
);
