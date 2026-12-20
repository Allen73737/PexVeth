import { and, count, desc, eq, sql } from "drizzle-orm";
import { skillVariables, type CreateSkillRequest, type Skill, type UpdateSkillRequest } from "@pexveth/api-contracts";
import { createId } from "@pexveth/shared-utils";
import { AppError } from "../../core/errors";
import type { Database } from "../../database/client";
import { skills } from "../../database/schema";
import { recordDeletion } from "../sync/service";

type SkillRow = typeof skills.$inferSelect;
const MAX_SKILLS = 500;

function toSkill(row: SkillRow): Skill {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    template: row.template,
    variables: skillVariables(row.template),
    useCount: row.useCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Skills: reusable prompt templates owned by one user. */
export class SkillService {
  constructor(private readonly db: Database) {}

  async list(ownerId: string): Promise<Skill[]> {
    const rows = await this.db
      .select()
      .from(skills)
      .where(eq(skills.ownerId, ownerId))
      .orderBy(desc(skills.useCount), desc(skills.updatedAt))
      .limit(MAX_SKILLS);
    return rows.map(toSkill);
  }

  async create(ownerId: string, input: CreateSkillRequest): Promise<Skill> {
    const [{ n }] = (await this.db.select({ n: count() }).from(skills).where(eq(skills.ownerId, ownerId))) as [{ n: number }];
    if (Number(n) >= MAX_SKILLS) throw new AppError("conflict", `You can have at most ${MAX_SKILLS} skills`);
    const [row] = await this.db
      .insert(skills)
      .values({ id: createId("skill"), ownerId, name: input.name, description: input.description ?? "", template: input.template })
      .returning();
    if (!row) throw new AppError("internal_error", "Could not create the skill");
    return toSkill(row);
  }

  async update(ownerId: string, id: string, patch: UpdateSkillRequest): Promise<Skill> {
    const { used, ...fields } = patch;
    const [row] = await this.db
      .update(skills)
      .set({
        ...fields,
        ...(used ? { useCount: sql`${skills.useCount} + 1` } : {}),
        // A use is not an edit: keep "updated" meaning the content changed.
        ...(Object.keys(fields).length > 0 ? { updatedAt: new Date() } : {}),
      })
      .where(and(eq(skills.id, id), eq(skills.ownerId, ownerId)))
      .returning();
    if (!row) throw new AppError("not_found", "Skill not found");
    return toSkill(row);
  }

  async remove(ownerId: string, id: string): Promise<void> {
    await recordDeletion(this.db, ownerId, "skill", id);
    const deleted = await this.db
      .delete(skills)
      .where(and(eq(skills.id, id), eq(skills.ownerId, ownerId)))
      .returning({ id: skills.id });
    if (deleted.length === 0) throw new AppError("not_found", "Skill not found");
  }
}
