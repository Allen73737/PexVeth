import { boolean, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./identity";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/**
 * Developer API keys. Only an HMAC-SHA256 digest (keyed with API_KEY_PEPPER) is stored; the key
 * itself is shown once at creation. `prefix` is a non-secret display handle.
 */
export const apiKeys = pgTable(
  "api_keys",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    digest: text("digest").notNull(),
    /** Allow-list of model refs; null means any model the account may use. */
    allowedModels: text("allowed_models").array(),
    /** Whether this key may fall back to, or explicitly select, paid models. */
    allowPaid: boolean("allow_paid").notNull().default(false),
    /** Spending cap per calendar month (UTC), in US cents; null means no cap. */
    monthlyBudgetCents: integer("monthly_budget_cents"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("api_keys_digest_uq").on(t.digest), index("api_keys_owner_idx").on(t.ownerId)],
);

/** One row per gateway request: the audit trail behind usage numbers. Token counts are never invented. */
export const apiRequests = pgTable(
  "api_requests",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    apiKeyId: text("api_key_id").references(() => apiKeys.id, { onDelete: "set null" }),
    endpoint: text("endpoint").notNull(),
    requestedModel: text("requested_model").notNull(),
    resolvedModel: text("resolved_model"),
    provider: text("provider"),
    statusCode: integer("status_code").notNull(),
    errorCode: text("error_code"),
    streamed: boolean("streamed").notNull(),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    usageSource: text("usage_source", { enum: ["provider_reported", "estimated"] }),
    /** Cost in millionths of a US dollar: 0 for free models, null when tokens or price are unknown. */
    costMicros: integer("cost_micros"),
    latencyMs: integer("latency_ms").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("api_requests_owner_created_idx").on(t.ownerId, t.createdAt.desc()),
    index("api_requests_key_created_idx").on(t.apiKeyId, t.createdAt.desc()),
  ],
);

/** Named model chains for the API: `pexveth/<name>` tries `models` in order (model aliases). */
export const modelAliases = pgTable(
  "model_aliases",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    /** Ordered `provider:model` refs; later ones are backups. */
    models: text("models").array().notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("model_aliases_owner_name_uq").on(t.ownerId, t.name)],
);
