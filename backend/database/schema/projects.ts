import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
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
    /** Model that indexes its files for search by meaning (D-028); null keeps keyword search only. */
    embeddingModel: text("embedding_model"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("projects_owner_updated_idx").on(t.ownerId, t.updatedAt.desc())],
);

/** Reference files and notes attached to a project; relevant excerpts are added to its chats. */
export const projectDocuments = pgTable(
  "project_documents",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["file", "note"] }).notNull(),
    name: text("name").notNull(),
    content: text("content").notNull(),
    size: integer("size").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("project_documents_project_idx").on(t.projectId)],
);

/** One indexed piece of a project file. Rebuilt whenever the file or the model changes. */
export const projectChunks = pgTable(
  "project_chunks",
  {
    documentId: text("document_id")
      .notNull()
      .references(() => projectDocuments.id, { onDelete: "cascade" }),
    ordinal: integer("ordinal").notNull(),
    model: text("model").notNull(),
    vector: jsonb("vector").$type<number[]>().notNull(),
  },
  (t) => [index("project_chunks_document_idx").on(t.documentId, t.model)],
);
