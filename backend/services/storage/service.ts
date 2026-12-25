import { readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { and, eq, lt, sql, type SQL } from "drizzle-orm";
import { createId } from "@pexveth/shared-utils";
import type { CompactStorageResponse, StorageCategory, StorageReport, StorageUsage } from "@pexveth/api-contracts";
import { AppError } from "../../core/errors";
import { queryRows, type Database } from "../../database/client";
import { auditEvents } from "../../database/schema";

type Counted = { items: string | number | null; bytes: string | number | null };

/**
 * Per-account queries. `bytes` is pg_column_size of whole rows: the size as stored, compression included.
 * It is an estimate of what the rows take inside the database, not of the folder on disk (indexes, free space).
 */
function queries(owner: string): Record<StorageCategory, SQL[]> {
  return {
    chats: [
      sql`select count(*) as items, coalesce(sum(pg_column_size(c.*)), 0) as bytes from conversations c where c.owner_id = ${owner}`,
      // Message rows without their images, which are counted on their own.
      sql`select count(*) as items, coalesce(sum(pg_column_size(m.*) - coalesce(pg_column_size(m.images), 0)), 0) as bytes
          from messages m join conversations c on c.id = m.conversation_id where c.owner_id = ${owner}`,
    ],
    images: [
      sql`select coalesce(sum(jsonb_array_length(m.images)), 0) as items, coalesce(sum(pg_column_size(m.images)), 0) as bytes
          from messages m join conversations c on c.id = m.conversation_id where c.owner_id = ${owner} and m.images is not null`,
    ],
    agents: [
      sql`select count(*) as items, coalesce(sum(pg_column_size(a.*)), 0) as bytes from agents a where a.owner_id = ${owner}`,
      sql`select count(*) as items, coalesce(sum(pg_column_size(x.*)), 0) as bytes from agent_memories x join agents a on a.id = x.agent_id where a.owner_id = ${owner}`,
      sql`select count(*) as items, coalesce(sum(pg_column_size(x.*)), 0) as bytes from agent_notes x join agents a on a.id = x.agent_id where a.owner_id = ${owner}`,
      sql`select count(*) as items, coalesce(sum(pg_column_size(x.*)), 0) as bytes from agent_reminders x join agents a on a.id = x.agent_id where a.owner_id = ${owner}`,
    ],
    projects: [
      sql`select count(*) as items, coalesce(sum(pg_column_size(p.*)), 0) as bytes from projects p where p.owner_id = ${owner}`,
      sql`select count(*) as items, coalesce(sum(pg_column_size(d.*)), 0) as bytes from project_documents d where d.owner_id = ${owner}`,
    ],
    meaning: [
      sql`select count(*) as items, coalesce(sum(pg_column_size(k.*)), 0) as bytes
          from project_chunks k join project_documents d on d.id = k.document_id where d.owner_id = ${owner}`,
    ],
    memories: [sql`select count(*) as items, coalesce(sum(pg_column_size(u.*)), 0) as bytes from user_memories u where u.owner_id = ${owner}`],
    apiLog: [sql`select count(*) as items, coalesce(sum(pg_column_size(r.*)), 0) as bytes from api_requests r where r.owner_id = ${owner}`],
    activity: [sql`select count(*) as items, coalesce(sum(pg_column_size(e.*)), 0) as bytes from audit_events e where e.user_id = ${owner}`],
    other: [
      sql`select count(*) as items, coalesce(sum(pg_column_size(t.*)), 0) as bytes from skills t where t.owner_id = ${owner}`,
      sql`select count(*) as items, coalesce(sum(pg_column_size(t.*)), 0) as bytes from connections t where t.owner_id = ${owner}`,
      sql`select count(*) as items, coalesce(sum(pg_column_size(t.*)), 0) as bytes from mcp_servers t where t.owner_id = ${owner}`,
      sql`select count(*) as items, coalesce(sum(pg_column_size(t.*)), 0) as bytes from model_aliases t where t.owner_id = ${owner}`,
      sql`select count(*) as items, coalesce(sum(pg_column_size(t.*)), 0) as bytes from api_keys t where t.owner_id = ${owner}`,
      sql`select count(*) as items, coalesce(sum(pg_column_size(t.*)), 0) as bytes from deletions t where t.owner_id = ${owner}`,
      sql`select count(*) as items, coalesce(sum(pg_column_size(t.*)), 0) as bytes from device_sessions t where t.owner_id = ${owner}`,
      sql`select count(*) as items, coalesce(sum(pg_column_size(t.*)), 0) as bytes from sync_commands t where t.owner_id = ${owner}`,
    ],
  };
}

async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) total += await folderBytes(path);
    else if (entry.isFile()) total += (await stat(path)).size;
  }
  return total;
}

/** What uses space, compacting the database, and clearing old activity (D-030). */
export class StorageService {
  private compacting = false;

  constructor(
    private readonly db: Database,
    /** Desktop only: the database belongs to this PC, so compacting and clearing activity are the user's call. */
    readonly available: boolean,
    /** PGlite folder, or null when the database is in memory or a server. */
    private readonly dataDir: string | null,
  ) {}

  async report(owner: string): Promise<StorageReport> {
    const usage: StorageUsage[] = [];
    // One at a time: PGlite has a single connection, and parallel queries would only queue.
    for (const [category, parts] of Object.entries(queries(owner)) as [StorageCategory, SQL[]][]) {
      let items = 0;
      let bytes = 0;
      for (const part of parts) {
        const [row] = await queryRows<Counted>(this.db, part);
        items += Number(row?.items ?? 0);
        bytes += Number(row?.bytes ?? 0);
      }
      usage.push({ category, items, bytes });
    }
    const [oldest] = await queryRows<{ at: string | Date | null }>(this.db, sql`select min(created_at) as at from audit_events where user_id = ${owner}`);
    const disk = await this.disk();
    return {
      available: this.available,
      usage,
      diskBytes: disk?.total ?? null,
      logBytes: disk?.log ?? null,
      oldestActivity: oldest?.at ? new Date(oldest.at).toISOString() : null,
    };
  }

  /**
   * Rewrites every table so space freed by deletions goes back to Windows. Blocks other queries while it runs.
   * The working log (pg_wal) is not shrunk by this; PGlite can't change its size while running (D-030).
   */
  async compact(owner: string): Promise<CompactStorageResponse> {
    this.requireAvailable();
    if (this.compacting) throw new AppError("conflict", "The database is already being compacted.");
    this.compacting = true;
    try {
      const beforeBytes = await this.dataBytes();
      await this.db.execute(sql`vacuum full`);
      // PGlite writes lazily; a checkpoint flushes the rewritten files so the size below is real.
      await this.db.execute(sql`checkpoint`);
      const afterBytes = await this.dataBytes();
      await this.audit(owner, "storage.compacted", { beforeBytes, afterBytes });
      return { beforeBytes, afterBytes };
    } finally {
      this.compacting = false;
    }
  }

  /** Removes this account's activity entries older than the given age. Recent ones always stay (contract minimum). */
  async clearActivity(owner: string, olderThanDays: number): Promise<number> {
    this.requireAvailable();
    const cutoff = new Date(Date.now() - olderThanDays * 86_400_000);
    const removed = await this.db
      .delete(auditEvents)
      .where(and(eq(auditEvents.userId, owner), lt(auditEvents.createdAt, cutoff)))
      .returning({ id: auditEvents.id });
    // The clearing itself is recorded, so the log shows that older entries were removed on purpose.
    await this.audit(owner, "storage.activity_cleared", { olderThanDays, removed: removed.length });
    return removed.length;
  }

  private requireAvailable() {
    if (!this.available) throw new AppError("forbidden", "Storage tools work in the PexVeth desktop app.");
  }

  /** The folder on disk, and the part of it that is the working log (pg_wal). */
  private async disk(): Promise<{ total: number; log: number } | null> {
    if (!this.dataDir) return null;
    try {
      const root = resolve(this.dataDir);
      const log = await folderBytes(join(root, "pg_wal")).catch(() => 0);
      return { total: await folderBytes(root), log };
    } catch {
      return null;
    }
  }

  /** Database files without the working log: the part that compacting can shrink. */
  private async dataBytes(): Promise<number | null> {
    const d = await this.disk();
    return d ? d.total - d.log : null;
  }

  private async audit(owner: string, action: string, metadata: Record<string, unknown>) {
    await this.db.insert(auditEvents).values({ id: createId("audit"), userId: owner, actor: "user", action, metadata, ip: null });
  }
}
