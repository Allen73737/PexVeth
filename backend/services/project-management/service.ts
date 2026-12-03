import { and, count, desc, eq, isNull } from "drizzle-orm";
import type { CreateProjectRequest, Project, UpdateProjectRequest } from "@pexveth/api-contracts";
import { createId } from "@pexveth/shared-utils";
import { AppError } from "../../core/errors";
import type { Database } from "../../database/client";
import { conversations, projects } from "../../database/schema";

type ProjectRow = typeof projects.$inferSelect;

const MAX_PROJECTS = 200;

function toProject(row: ProjectRow, conversationCount: number): Project {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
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
  }
}
