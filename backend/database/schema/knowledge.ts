import { sql } from "drizzle-orm";
import { bigint, boolean, customType, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./identity";

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/** A folder on this PC the user chose to search (D-034). Its files are read here and never uploaded. */
export const knowledgeFolders = pgTable(
  "knowledge_folders",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    name: text("name").notNull(),
    status: text("status", { enum: ["indexing", "ready", "error"] }).notNull().default("indexing"),
    error: text("error"),
    fileCount: integer("file_count").notNull().default(0),
    chunkCount: integer("chunk_count").notNull().default(0),
    /** Search by meaning: the embedding model, or null for keywords only. */
    embeddingModel: text("embedding_model"),
    /** The user agreed that file text may be sent to a cloud embedding model. Local models need no consent. */
    cloudConsent: boolean("cloud_consent").notNull().default(false),
    indexedAt: timestamp("indexed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("knowledge_folders_owner_idx").on(t.ownerId)],
);

/** One piece of a file in a knowledge folder, with a keyword index and an optional meaning vector. */
export const knowledgeChunks = pgTable(
  "knowledge_chunks",
  {
    id: text("id").primaryKey(),
    folderId: text("folder_id")
      .notNull()
      .references(() => knowledgeFolders.id, { onDelete: "cascade" }),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Relative to the folder, with forward slashes. */
    path: text("path").notNull(),
    ordinal: integer("ordinal").notNull(),
    /** Line the piece starts on, from 1. */
    line: integer("line").notNull(),
    text: text("text").notNull(),
    mtimeMs: bigint("mtime_ms", { mode: "number" }).notNull(),
    vector: jsonb("vector").$type<number[]>(),
    tsv: tsvector("tsv").generatedAlwaysAs(sql`to_tsvector('simple', "text")`),
  },
  (t) => [index("knowledge_chunks_folder_idx").on(t.folderId, t.path), index("knowledge_chunks_tsv_idx").using("gin", t.tsv)],
);
