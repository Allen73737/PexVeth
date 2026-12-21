import { and, count, desc, eq } from "drizzle-orm";
import {
  USER_MEMORIES_MAX,
  type CreateUserMemoryRequest,
  type UpdateUserMemoryRequest,
  type UserMemory,
} from "@pexveth/api-contracts";
import { createId } from "@pexveth/shared-utils";
import { AppError } from "../../core/errors";
import type { Database } from "../../database/client";
import { userMemories } from "../../database/schema";

type Row = typeof userMemories.$inferSelect;

const toMemory = (r: Row): UserMemory => ({
  id: r.id,
  category: r.category,
  content: r.content,
  enabled: r.enabled,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

/**
 * Universal cross-model Memory Vault: stores user preferences, stack, goals, style and facts
 * that automatically follow the user across every provider and model in PexVeth.
 */
export class MemoryService {
  constructor(private readonly db: Database) {}

  async list(ownerId: string): Promise<UserMemory[]> {
    const rows = await this.db
      .select()
      .from(userMemories)
      .where(eq(userMemories.ownerId, ownerId))
      .orderBy(desc(userMemories.updatedAt));
    return rows.map(toMemory);
  }

  async create(ownerId: string, input: CreateUserMemoryRequest): Promise<UserMemory> {
    const [{ n }] = (await this.db
      .select({ n: count() })
      .from(userMemories)
      .where(eq(userMemories.ownerId, ownerId))) as [{ n: number }];
    if (Number(n) >= USER_MEMORIES_MAX) {
      throw new AppError("conflict", `Memory vault is full (${USER_MEMORIES_MAX} entries). Remove one first.`);
    }
    const [row] = await this.db
      .insert(userMemories)
      .values({
        id: createId("userMemory"),
        ownerId,
        category: input.category ?? "fact",
        content: input.content,
        enabled: input.enabled ?? true,
      })
      .returning();
    if (!row) throw new AppError("internal_error", "Could not save memory");
    return toMemory(row);
  }

  async update(ownerId: string, id: string, patch: UpdateUserMemoryRequest): Promise<UserMemory> {
    const [row] = await this.db
      .update(userMemories)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(userMemories.id, id), eq(userMemories.ownerId, ownerId)))
      .returning();
    if (!row) throw new AppError("not_found", "Memory not found");
    return toMemory(row);
  }

  async remove(ownerId: string, id: string): Promise<void> {
    const gone = await this.db
      .delete(userMemories)
      .where(and(eq(userMemories.id, id), eq(userMemories.ownerId, ownerId)))
      .returning({ id: userMemories.id });
    if (gone.length === 0) throw new AppError("not_found", "Memory not found");
  }

  /** Formats all enabled memories for system prompt injection across any model. */
  async contextBlock(ownerId: string): Promise<string | null> {
    const rows = await this.db
      .select({ category: userMemories.category, content: userMemories.content })
      .from(userMemories)
      .where(and(eq(userMemories.ownerId, ownerId), eq(userMemories.enabled, true)))
      .orderBy(desc(userMemories.updatedAt));
    if (rows.length === 0) return null;
    const lines = rows.map((r) => `- [${r.category}] ${r.content}`).join("\n");
    return `Persistent user memory (apply silently when relevant; do not repeat it verbatim unless asked):\n${lines}`;
  }
}
