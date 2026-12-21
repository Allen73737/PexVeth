import { and, asc, count, desc, eq, isNull, sum } from "drizzle-orm";
import {
  PROJECT_DOCUMENTS_MAX,
  PROJECT_KNOWLEDGE_MAX_CHARS,
  type CreateProjectDocumentRequest,
  type CreateProjectRequest,
  type Project,
  type ProjectDocument,
  type UpdateProjectRequest,
} from "@pexveth/api-contracts";
import { createId } from "@pexveth/shared-utils";
import { AppError } from "../../core/errors";
import type { Database } from "../../database/client";
import { conversations, projectDocuments, projects } from "../../database/schema";
import { recordDeletion } from "../sync/service";

type ProjectRow = typeof projects.$inferSelect;

const MAX_PROJECTS = 200;

function toProject(row: ProjectRow, conversationCount: number): Project {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    embeddingModel: row.embeddingModel,
    conversationCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Projects group chats and give them shared instructions. Every query is scoped to the owner. */
export class ProjectService {
  constructor(private readonly db: Database) {}

  private async counts(ownerId: string): Promise<Map<string, number>> {
    const rows = await this.db
      .select({ projectId: conversations.projectId, n: count() })
      .from(conversations)
      .where(and(eq(conversations.ownerId, ownerId), isNull(conversations.archivedAt)))
      .groupBy(conversations.projectId);
    return new Map(rows.filter((r) => r.projectId).map((r) => [r.projectId!, Number(r.n)]));
  }

  async list(ownerId: string): Promise<Project[]> {
    const [rows, counts] = await Promise.all([
      this.db.select().from(projects).where(eq(projects.ownerId, ownerId)).orderBy(desc(projects.updatedAt)).limit(MAX_PROJECTS),
      this.counts(ownerId),
    ]);
    return rows.map((r) => toProject(r, counts.get(r.id) ?? 0));
  }

  async get(ownerId: string, id: string): Promise<Project> {
    const row = await this.require(ownerId, id);
    return toProject(row, (await this.counts(ownerId)).get(id) ?? 0);
  }

  async require(ownerId: string, id: string): Promise<ProjectRow> {
    const [row] = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, id), eq(projects.ownerId, ownerId)))
      .limit(1);
    if (!row) throw new AppError("not_found", "Project not found");
    return row;
  }

  async create(ownerId: string, input: CreateProjectRequest): Promise<Project> {
    const [{ n }] = (await this.db.select({ n: count() }).from(projects).where(eq(projects.ownerId, ownerId))) as [{ n: number }];
    if (Number(n) >= MAX_PROJECTS) throw new AppError("conflict", `You can have at most ${MAX_PROJECTS} projects`);
    const [row] = await this.db
      .insert(projects)
      .values({
        id: createId("project"),
        ownerId,
        name: input.name,
        description: input.description ?? "",
        instructions: input.instructions ?? "",
      })
      .returning();
    if (!row) throw new AppError("internal_error", "Could not create the project");
    return toProject(row, 0);
  }

  async update(ownerId: string, id: string, patch: UpdateProjectRequest): Promise<Project> {
    await this.require(ownerId, id);
    const [row] = await this.db
      .update(projects)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(projects.id, id), eq(projects.ownerId, ownerId)))
      .returning();
    if (!row) throw new AppError("not_found", "Project not found");
    return this.get(ownerId, row.id);
  }

  /** Deletes the project only. Its chats stay, outside any project (FK `on delete set null`). */
  async remove(ownerId: string, id: string): Promise<void> {
    const deleted = await this.db
      .delete(projects)
      .where(and(eq(projects.id, id), eq(projects.ownerId, ownerId)))
      .returning({ id: projects.id });
    if (deleted.length === 0) throw new AppError("not_found", "Project not found");
    await recordDeletion(this.db, ownerId, "project", id);
  }

  // Knowledge: reference files and notes.

  async listDocuments(ownerId: string, projectId: string): Promise<ProjectDocument[]> {
    await this.require(ownerId, projectId);
    const rows = await this.db
      .select()
      .from(projectDocuments)
      .where(eq(projectDocuments.projectId, projectId))
      .orderBy(asc(projectDocuments.kind), asc(projectDocuments.name));
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      name: r.name,
      size: r.size,
      preview: r.content.replace(/\s+/g, " ").trim().slice(0, 160),
      createdAt: r.createdAt.toISOString(),
    }));
  }

  /** Full text of a project's documents and notes, for retrieval tools. */
  async documentTexts(ownerId: string, projectId: string): Promise<{ name: string; kind: "file" | "note"; content: string }[]> {
    await this.require(ownerId, projectId);
    return this.db
      .select({ name: projectDocuments.name, kind: projectDocuments.kind, content: projectDocuments.content })
      .from(projectDocuments)
      .where(eq(projectDocuments.projectId, projectId))
      .orderBy(asc(projectDocuments.kind), asc(projectDocuments.name));
  }

  async addDocument(ownerId: string, projectId: string, input: CreateProjectDocumentRequest): Promise<ProjectDocument> {
    await this.require(ownerId, projectId);
    const [totals] = (await this.db
      .select({ n: count(), chars: sum(projectDocuments.size) })
      .from(projectDocuments)
      .where(eq(projectDocuments.projectId, projectId))) as [{ n: number; chars: string | null }];
    if (Number(totals.n) >= PROJECT_DOCUMENTS_MAX) throw new AppError("conflict", `A project can hold at most ${PROJECT_DOCUMENTS_MAX} files and notes`);
    if (Number(totals.chars ?? 0) + input.content.length > PROJECT_KNOWLEDGE_MAX_CHARS) {
      throw new AppError("payload_too_large", "This project's files are full (2 million characters). Remove a file first.");
    }
    const [row] = await this.db
      .insert(projectDocuments)
      .values({ id: createId("document"), projectId, ownerId, kind: input.kind, name: input.name, content: input.content, size: input.content.length })
      .returning();
    if (!row) throw new AppError("internal_error", "Could not save the file");
    await this.db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId));
    return { id: row.id, kind: row.kind, name: row.name, size: row.size, preview: row.content.replace(/\s+/g, " ").trim().slice(0, 160), createdAt: row.createdAt.toISOString() };
  }

  async removeDocument(ownerId: string, projectId: string, documentId: string): Promise<void> {
    await this.require(ownerId, projectId);
    const deleted = await this.db
      .delete(projectDocuments)
      .where(and(eq(projectDocuments.id, documentId), eq(projectDocuments.projectId, projectId)))
      .returning({ id: projectDocuments.id });
    if (deleted.length === 0) throw new AppError("not_found", "File not found");
    // The project's files travel with it, so the project counts as changed.
    await this.db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId));
  }
}
