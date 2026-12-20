import { boolean, index, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./identity";

/**
 * An MCP server the user added (D-017): a program on this PC, or an online server (D-023). Keys are
 * sealed (core/vault.ts). Servers are used only by the desktop engine.
 */
export const mcpServers = pgTable(
  "mcp_servers",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    transport: text("transport", { enum: ["stdio", "http"] }).notNull().default("stdio"),
    /** The program, or the address of an online server. */
    command: text("command").notNull(),
    args: jsonb("args").$type<string[]>().notNull().default([]),
    /** Sealed JSON: environment variables, or headers for an online server. */
    secrets: text("secrets"),
    /** The names in `secrets`, so they can be shown without opening it. */
    secretNames: jsonb("secret_names").$type<string[]>().notNull().default([]),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("mcp_servers_owner_idx").on(t.ownerId), uniqueIndex("mcp_servers_owner_name_uq").on(t.ownerId, t.name)],
);
