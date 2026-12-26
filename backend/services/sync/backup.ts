import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { and, eq, inArray, or } from "drizzle-orm";
import type { BackupContents, BackupFile, BackupState, OpenBackupRequest } from "@pexveth/api-contracts";
import { AppError } from "../../core/errors";
import type { Vault } from "../../core/vault";
import type { Database } from "../../database/client";
import { backupSettings, deletions, labSets, meetings, modelAliases, workflows } from "../../database/schema";
import { open, revive, seal, SyncService, type DeletedKind, type Snapshot, type SyncReport } from "./service";

type Workflow = typeof workflows.$inferSelect;
type Alias = typeof modelAliases.$inferSelect;

/** A sync snapshot plus what stays on one PC while syncing but must survive losing it. */
export interface BackupSnapshot extends Snapshot {
  workflows?: Pick<Workflow, "id" | "name" | "graph" | "createdAt" | "updatedAt">[];
  aliases?: Omit<Alias, "ownerId">[];
  labSets?: Omit<typeof labSets.$inferSelect, "ownerId">[];
  meetings?: Omit<typeof meetings.$inferSelect, "ownerId" | "conversationId">[];
}

const DAY_MS = 24 * 60 * 60_000;
const MAX_FILE_BYTES = 1024 * 1024 * 1024;
const FILE = /^PexVeth-([0-9a-f]{8})-\d{8}-\d{6}\.pvbackup$/;

/** Marks whose backup a file is, so thinning out old ones never touches another account's. */
const tagOf = (ownerId: string) => createHash("sha256").update(`backup:${ownerId}`).digest("hex").slice(0, 8);

function fileName(ownerId: string, at: Date): string {
  const stamp = at.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  return `PexVeth-${tagOf(ownerId)}-${stamp}.pvbackup`;
}

/**
 * Encrypted backups to a folder, by hand or daily, and restoring them (D-037). Restoring only adds what
 * is missing and updates what is older; it never removes anything made since the backup.
 */
export class BackupService {
  private readonly running = new Set<string>();

  constructor(
    private readonly db: Database,
    private readonly vault: Vault,
    /** Files on this PC: the desktop engine only. */
    readonly available: boolean,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async state(ownerId: string): Promise<BackupState> {
    const row = await this.row(ownerId);
    return {
      available: this.available,
      settings: row ? { folder: row.folder, auto: row.auto, keep: row.keep, lastRunAt: row.lastRunAt?.toISOString() ?? null, lastError: row.lastError } : null,
      // A drive that is unplugged right now is not an error here; the next backup reports it.
      files: row && this.available ? await this.files(row.folder).catch(() => []) : [],
    };
  }

  async configure(ownerId: string, input: { folder: string; passphrase?: string | undefined; auto: boolean; keep: number }): Promise<void> {
    await this.requireFolder(input.folder);
    const current = await this.row(ownerId);
    const passphrase = input.passphrase ? this.vault.seal(input.passphrase, `backup:${ownerId}`) : current?.passphrase;
    if (!passphrase) throw new AppError("validation_failed", "Choose a passphrase for your backups");
    const values = { folder: input.folder, passphrase, auto: input.auto, keep: input.keep, lastError: null };
    await this.db.insert(backupSettings).values({ ownerId, ...values }).onConflictDoUpdate({ target: backupSettings.ownerId, set: values });
  }

  /** Stops backups. The files already made stay. */
  async disable(ownerId: string): Promise<void> {
    await this.db.delete(backupSettings).where(eq(backupSettings.ownerId, ownerId));
  }

  async run(ownerId: string): Promise<BackupFile> {
    const config = await this.row(ownerId);
    if (!config) throw new AppError("not_found", "Backups are not set up");
    if (this.running.has(ownerId)) throw new AppError("conflict", "A backup is already running.");
    this.running.add(ownerId);
    try {
      await this.requireFolder(config.folder);
      const passphrase = this.vault.open(config.passphrase, `backup:${ownerId}`);
      if (passphrase === null) throw new Error("The saved passphrase can't be read on this PC. Set up backups again.");
      await mkdir(config.folder, { recursive: true });
      const at = this.now();
      const name = fileName(ownerId, at);
      const path = join(config.folder, name);
      await writeFile(`${path}.tmp`, await seal(await this.snapshot(ownerId), passphrase));
      // A backup counts only once it has been read back from the drive and opened.
      if (!(await open(await readFile(`${path}.tmp`), passphrase))) {
        await unlink(`${path}.tmp`);
        throw new Error("The backup could not be read back from that drive.");
      }
      await rename(`${path}.tmp`, path);
      await this.thinOut(ownerId, config.folder, config.keep);
      await this.db.update(backupSettings).set({ lastRunAt: at, lastError: null }).where(eq(backupSettings.ownerId, ownerId));
      return { name, bytes: (await stat(path)).size, at: at.toISOString() };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.db.update(backupSettings).set({ lastError: message }).where(eq(backupSettings.ownerId, ownerId));
      throw err instanceof AppError ? err : new AppError("upstream_error", `Backup failed: ${message}`);
    } finally {
      this.running.delete(ownerId);
    }
  }

  /** Runs every daily backup that is due. One account's failure doesn't stop the others. */
  async runDue(): Promise<number> {
    if (!this.available) return 0;
    const rows = await this.db.select().from(backupSettings).where(eq(backupSettings.auto, true));
    let done = 0;
    for (const r of rows) {
      if (r.lastRunAt && this.now().getTime() - r.lastRunAt.getTime() < DAY_MS) continue;
      await this.run(r.ownerId).then(() => done++, () => {}); // The error is kept in lastError and shown in Settings.
    }
    return done;
  }

  async list(folder: string): Promise<BackupFile[]> {
    await this.requireFolder(folder);
    return this.files(folder);
  }

  async preview(input: OpenBackupRequest): Promise<BackupContents> {
    const s = await this.openFile(input);
    return {
      at: s.at,
      chats: s.conversations.length,
      messages: s.conversations.reduce((n, c) => n + c.messages.length, 0),
      projects: s.projects.length,
      agents: s.agents.length,
      skills: s.skills.length,
      memories: s.userMemories?.length ?? 0,
      workflows: s.workflows?.length ?? 0,
      aliases: s.aliases?.length ?? 0,
    };
  }

  /** Puts a backup back in one transaction: either all of it arrives or nothing changes. */
  async restore(ownerId: string, input: OpenBackupRequest): Promise<Pick<SyncReport, "added" | "updated">> {
    const s = await this.openFile(input);
    const report: SyncReport = { devices: 0, added: 0, updated: 0, deleted: 0, unreadable: [] };
    await this.db.transaction(async (transaction) => {
      const tx = transaction as unknown as Database;
      await this.undelete(tx, ownerId, s);
      await new SyncService(tx, this.vault, true).merge(ownerId, { ...s, deletions: [] }, report);
      for (const raw of s.workflows ?? []) {
        // Off until the user turns it on: a restored automation must not start acting by itself.
        const added = await tx
          .insert(workflows)
          .values({ ...revive(raw), ownerId, enabled: false })
          .onConflictDoNothing()
          .returning({ id: workflows.id });
        report.added += added.length;
      }
      for (const raw of s.labSets ?? []) {
        const added = await tx.insert(labSets).values({ ...revive(raw), ownerId }).onConflictDoNothing().returning({ id: labSets.id });
        report.added += added.length;
      }
      for (const raw of s.meetings ?? []) {
        const added = await tx.insert(meetings).values({ ...revive(raw), ownerId }).onConflictDoNothing().returning({ id: meetings.id });
        report.added += added.length;
      }
      for (const raw of s.aliases ?? []) {
        const added = await tx.insert(modelAliases).values({ ...revive(raw), ownerId }).onConflictDoNothing().returning({ id: modelAliases.id });
        report.added += added.length;
      }
    });
    return { added: report.added, updated: report.updated };
  }

  // -------------------------------------------------------------------------

  /**
   * The user asked for these back, so forget that they were deleted. They also count as changed now;
   * otherwise another synced PC, which remembers the deletion too, would remove them again.
   */
  private async undelete(tx: Database, ownerId: string, s: BackupSnapshot): Promise<void> {
    const at = this.now().toISOString() as unknown as Date;
    const groups: [DeletedKind, { id: string; updatedAt?: Date }[]][] = [
      ["conversation", s.conversations.map((c) => c.row)],
      ["project", s.projects.map((p) => p.row)],
      ["agent", s.agents.map((a) => a.row)],
      ["skill", s.skills],
      ["userMemory", s.userMemories ?? []],
      ["memory", s.agents.flatMap((a) => a.memories).map((m) => ({ id: m.id }))],
      ["note", s.agents.flatMap((a) => a.notes)],
    ];
    for (const [kind, rows] of groups) {
      if (!rows.length) continue;
      const gone = await tx
        .delete(deletions)
        .where(and(eq(deletions.ownerId, ownerId), eq(deletions.kind, kind), or(...chunk(rows.map((r) => r.id)).map((ids) => inArray(deletions.entityId, ids)))))
        .returning({ id: deletions.entityId });
      const ids = new Set(gone.map((g) => g.id));
      for (const r of rows) if (ids.has(r.id) && r.updatedAt) r.updatedAt = at;
    }
  }

  private async snapshot(ownerId: string): Promise<BackupSnapshot> {
    const base = await new SyncService(this.db, this.vault, true).snapshot(ownerId, "backup");
    const flows = await this.db.select().from(workflows).where(eq(workflows.ownerId, ownerId));
    const aliases = await this.db.select().from(modelAliases).where(eq(modelAliases.ownerId, ownerId));
    const tests = await this.db.select().from(labSets).where(eq(labSets.ownerId, ownerId));
    const talks = await this.db.select().from(meetings).where(eq(meetings.ownerId, ownerId));
    return {
      ...base,
      // Not the webhook's secret address or the schedule's next run: they belong to the live workflow.
      workflows: flows.map(({ id, name, graph, createdAt, updatedAt }) => ({ id, name, graph, createdAt, updatedAt })),
      aliases: aliases.map(({ ownerId: _o, ...a }) => a),
      labSets: tests.map(({ ownerId: _o, ...t }) => t),
      meetings: talks.map(({ ownerId: _o, conversationId: _c, ...m }) => m),
    };
  }

  private async openFile({ folder, name, passphrase }: OpenBackupRequest): Promise<BackupSnapshot> {
    await this.requireFolder(folder);
    const path = join(folder, name);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw new AppError("not_found", "That backup is no longer in the folder");
    if (info.size > MAX_FILE_BYTES) throw new AppError("payload_too_large", "That file is too large to be a backup");
    const s = (await open(await readFile(path), passphrase)) as BackupSnapshot | null;
    if (!s) throw new AppError("validation_failed", "Couldn't open that backup. Check the passphrase; the file may also be damaged.");
    return s;
  }

  private async files(folder: string): Promise<BackupFile[]> {
    const out: BackupFile[] = [];
    for (const name of await readdir(folder)) {
      if (!FILE.test(name)) continue;
      const info = await stat(join(folder, name)).catch(() => null);
      if (info?.isFile()) out.push({ name, bytes: info.size, at: info.mtime.toISOString() });
    }
    // Names carry the time, so they sort by it.
    return out.sort((a, b) => b.name.slice(17).localeCompare(a.name.slice(17)));
  }

  private async thinOut(ownerId: string, folder: string, keep: number): Promise<void> {
    const mine = (await this.files(folder)).filter((f) => FILE.exec(f.name)?.[1] === tagOf(ownerId));
    for (const old of mine.slice(keep)) await unlink(join(folder, old.name)).catch(() => {});
  }

  private async requireFolder(folder: string): Promise<void> {
    if (!this.available) throw new AppError("forbidden", "Backups work in the PexVeth desktop app");
    if (!isAbsolute(folder)) throw new AppError("validation_failed", "Choose a folder on this PC");
    if (!(await stat(folder).then((s) => s.isDirectory(), () => false))) throw new AppError("validation_failed", "That folder can't be found. Is the drive connected?");
  }

  private async row(ownerId: string) {
    const [row] = await this.db.select().from(backupSettings).where(eq(backupSettings.ownerId, ownerId));
    return row;
  }
}

function chunk<T>(items: T[], size = 1000): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
