import { and, asc, count, eq } from "drizzle-orm";
import type { CreateModelAliasRequest, ModelAlias, UpdateModelAliasRequest } from "@pexveth/api-contracts";
import { createId } from "@pexveth/shared-utils";
import { AppError } from "../../core/errors";
import type { Database } from "../../database/client";
import { modelAliases } from "../../database/schema";

type AliasRow = typeof modelAliases.$inferSelect;
const MAX_ALIASES = 50;

const toAlias = (r: AliasRow): ModelAlias => ({
  id: r.id,
  name: r.name,
  description: r.description,
  models: r.models,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

/** Model aliases: an owner's named, ordered chains of models for the API gateway. */
export class ModelAliasService {
  constructor(private readonly db: Database) {}

  async list(ownerId: string): Promise<ModelAlias[]> {
    const rows = await this.db.select().from(modelAliases).where(eq(modelAliases.ownerId, ownerId)).orderBy(asc(modelAliases.name));
    return rows.map(toAlias);
  }

  async create(ownerId: string, input: CreateModelAliasRequest): Promise<ModelAlias> {
    const [{ n }] = (await this.db.select({ n: count() }).from(modelAliases).where(eq(modelAliases.ownerId, ownerId))) as [{ n: number }];
    if (Number(n) >= MAX_ALIASES) throw new AppError("conflict", `You can have at most ${MAX_ALIASES} aliases`);
    if (await this.find(ownerId, input.name)) throw new AppError("conflict", `An alias named “${input.name}” already exists`);
    const [row] = await this.db
      .insert(modelAliases)
      .values({ id: createId("modelAlias"), ownerId, name: input.name, description: input.description ?? "", models: input.models })
      .returning();
    if (!row) throw new AppError("internal_error", "Could not create the alias");
    return toAlias(row);
  }

  async update(ownerId: string, id: string, patch: UpdateModelAliasRequest): Promise<ModelAlias> {
    const [row] = await this.db
      .update(modelAliases)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(modelAliases.id, id), eq(modelAliases.ownerId, ownerId)))
      .returning();
    if (!row) throw new AppError("not_found", "Alias not found");
    return toAlias(row);
  }

  async remove(ownerId: string, id: string): Promise<void> {
    const deleted = await this.db
      .delete(modelAliases)
      .where(and(eq(modelAliases.id, id), eq(modelAliases.ownerId, ownerId)))
      .returning({ id: modelAliases.id });
    if (deleted.length === 0) throw new AppError("not_found", "Alias not found");
  }

  async find(ownerId: string, name: string): Promise<ModelAlias | null> {
    const [row] = await this.db
      .select()
      .from(modelAliases)
      .where(and(eq(modelAliases.ownerId, ownerId), eq(modelAliases.name, name)))
      .limit(1);
    return row ? toAlias(row) : null;
  }
}
