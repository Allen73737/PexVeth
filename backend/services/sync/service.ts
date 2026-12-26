import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import { and, eq, inArray, lt } from "drizzle-orm";
import { createId } from "@pexveth/shared-utils";
import { AppError } from "../../core/errors";
import type { Vault } from "../../core/vault";
import type { Database } from "../../database/client";
import { agentMemories, agentNotes, agents, conversations, deletions, messages, projectDocuments, projects, skills, syncSettings, userMemories } from "../../database/schema";

/**
 * Sync between the user's PCs (D-029) through a folder that a cloud drive already copies around
 * (OneDrive, Dropbox, Google Drive). Each PC writes one file, encrypted with the user's passphrase,
 * and reads the others'. Keys, sign-ins, MCP servers and email accounts never go in it.
 */

const SUBFOLDER = "PexVeth Sync";
const FORMAT = 1;
const scryptAsync = promisify(scrypt) as (pass: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;

type Conversation = typeof conversations.$inferSelect;
type Message = typeof messages.$inferSelect;
type ProjectRow = typeof projects.$inferSelect;
type Doc = typeof projectDocuments.$inferSelect;
type AgentRow = typeof agents.$inferSelect;
type Memory = typeof agentMemories.$inferSelect;
type Note = typeof agentNotes.$inferSelect;
type Skill = typeof skills.$inferSelect;
type Deletion = typeof deletions.$inferSelect;
type UserMemoryRow = typeof userMemories.$inferSelect;

/** What one PC writes. Dates travel as ISO text and owners are left out: each PC files them under its own user. */
export interface Snapshot {
  format: number;
  device: string;
  at: string;
  conversations: { row: Omit<Conversation, "ownerId">; messages: Message[] }[];
  projects: { row: Omit<ProjectRow, "ownerId">; documents: Omit<Doc, "ownerId">[] }[];
  agents: { row: Omit<AgentRow, "ownerId">; memories: Memory[]; notes: Note[] }[];
  skills: Omit<Skill, "ownerId">[];
  userMemories?: Omit<UserMemoryRow, "ownerId">[];
  deletions: Omit<Deletion, "ownerId">[];
}

export type DeletedKind = Deletion["kind"];

/** Remembers that something was deleted, so another PC deletes it too instead of sending it back. */
export async function recordDeletion(db: Database, ownerId: string, kind: DeletedKind, entityId: string): Promise<void> {
  await db.insert(deletions).values({ ownerId, kind, entityId, deletedAt: new Date() }).onConflictDoNothing();
}

// ---- File format: "PVSYNC1" + salt(16) + iv(12) + tag(16) + AES-256-GCM(gzip(JSON)) ----

const MAGIC = Buffer.from("PVSYNC1");

async function keyFor(passphrase: string, salt: Buffer): Promise<Buffer> {
  return scryptAsync(passphrase.normalize("NFC"), salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

export async function seal(snapshot: Snapshot, passphrase: string): Promise<Buffer> {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", await keyFor(passphrase, salt), iv);
  const body = Buffer.concat([cipher.update(gzipSync(JSON.stringify(snapshot))), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), body]);
}

/** Null if it isn't a sync file, or the passphrase is different. */
export async function open(file: Buffer, passphrase: string): Promise<Snapshot | null> {
  if (file.length < MAGIC.length + 44 || !file.subarray(0, MAGIC.length).equals(MAGIC)) return null;
  let at = MAGIC.length;
  const take = (n: number) => file.subarray(at, (at += n));
  const [salt, iv, tag] = [take(16), take(12), take(16)];
  try {
    const decipher = createDecipheriv("aes-256-gcm", await keyFor(passphrase, salt), iv);
    decipher.setAuthTag(tag);
    const json = gunzipSync(Buffer.concat([decipher.update(file.subarray(at)), decipher.final()]), { maxOutputLength: 512 * 1024 * 1024 });
    const snapshot = JSON.parse(json.toString("utf8")) as Snapshot;
    return snapshot.format === FORMAT ? snapshot : null;
  } catch {
    return null;
  }
}

// ---- Merging ----

const time = (v: Date | string | null | undefined) => (v ? new Date(v).getTime() : 0);
/** JSON turns dates into text; these columns are dates again on the way in. */
const DATES = new Set(["createdAt", "updatedAt", "archivedAt", "routineNextAt", "deletedAt"]);
export function revive<T extends object>(row: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[k] = DATES.has(k) && typeof v === "string" ? new Date(v) : v;
  return out as T;
}

export interface SyncReport {
  devices: number;
  added: number;
  updated: number;
  deleted: number;
  /** Files from other PCs that could not be opened, usually because of a different passphrase. */
  unreadable: string[];
}

export class SyncService {
  constructor(
    private readonly db: Database,
    private readonly vault: Vault,
    readonly available: boolean,
  ) {}

  async settings(ownerId: string) {
    const [row] = await this.db.select().from(syncSettings).where(eq(syncSettings.ownerId, ownerId));
    return row ? { folder: row.folder, lastRunAt: row.lastRunAt?.toISOString() ?? null, lastError: row.lastError, lastReport: row.lastReport } : null;
  }

  async configure(ownerId: string, folder: string, passphrase: string): Promise<void> {
    if (!this.available) throw new AppError("forbidden", "Sync works in the PexVeth desktop app");
    if (!isAbsolute(folder)) throw new AppError("validation_failed", "Choose a folder on this PC");
    const isDir = await stat(folder).then((s) => s.isDirectory(), () => false);
    if (!isDir) throw new AppError("validation_failed", "That folder doesn't exist");
    const [current] = await this.db.select().from(syncSettings).where(eq(syncSettings.ownerId, ownerId));
    const device = current?.device ?? createId("device");
    const sealed = this.vault.seal(passphrase, `sync:${ownerId}`);
    await this.db
      .insert(syncSettings)
      .values({ ownerId, folder, device, passphrase: sealed })
      .onConflictDoUpdate({ target: syncSettings.ownerId, set: { folder, passphrase: sealed, lastError: null } });
  }

  /** Stops syncing. The files already in the folder stay, so other PCs keep what they have. */
  async disable(ownerId: string): Promise<void> {
    await this.db.delete(syncSettings).where(eq(syncSettings.ownerId, ownerId));
  }

  async owners(): Promise<string[]> {
    return (await this.db.select({ ownerId: syncSettings.ownerId }).from(syncSettings)).map((r) => r.ownerId);
  }

  /** Reads the other PCs' files, merges them in, then writes this PC's own. */
  async run(ownerId: string): Promise<SyncReport> {
    const [config] = await this.db.select().from(syncSettings).where(eq(syncSettings.ownerId, ownerId));
    if (!config) throw new AppError("not_found", "Sync is not set up");
    const passphrase = this.vault.open(config.passphrase, `sync:${ownerId}`);
    const report: SyncReport = { devices: 0, added: 0, updated: 0, deleted: 0, unreadable: [] };
    try {
      if (passphrase === null) throw new Error("The saved passphrase can't be read on this PC. Set up sync again.");
      const dir = join(config.folder, SUBFOLDER);
      await mkdir(dir, { recursive: true });
      for (const name of await readdir(dir)) {
        if (!name.endsWith(".pvsync") || name === `${config.device}.pvsync`) continue;
        const theirs = await open(await readFile(join(dir, name)), passphrase);
        if (!theirs) {
          report.unreadable.push(name);
          continue;
        }
        report.devices++;
        await this.merge(ownerId, theirs, report);
      }
      const file = join(dir, `${config.device}.pvsync`);
      // Written beside it first, so another PC never reads half a file.
      await writeFile(`${file}.tmp`, await seal(await this.snapshot(ownerId, config.device), passphrase));
      await rename(`${file}.tmp`, file);
      await this.db.update(syncSettings).set({ lastRunAt: new Date(), lastError: null, lastReport: report }).where(eq(syncSettings.ownerId, ownerId));
      return report;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.db.update(syncSettings).set({ lastRunAt: new Date(), lastError: message }).where(eq(syncSettings.ownerId, ownerId));
      throw new AppError("upstream_error", `Sync failed: ${message}`);
    }
  }

  async snapshot(ownerId: string, device: string): Promise<Snapshot> {
    const strip = <T extends { ownerId: string }>({ ownerId: _o, ...rest }: T) => rest;
    const convos = await this.db.select().from(conversations).where(eq(conversations.ownerId, ownerId));
    const msgs = convos.length ? await this.db.select().from(messages).where(inArray(messages.conversationId, convos.map((c) => c.id))) : [];
    const projs = await this.db.select().from(projects).where(eq(projects.ownerId, ownerId));
    const docs = await this.db.select().from(projectDocuments).where(eq(projectDocuments.ownerId, ownerId));
    const ags = await this.db.select().from(agents).where(eq(agents.ownerId, ownerId));
    const mems = ags.length ? await this.db.select().from(agentMemories).where(inArray(agentMemories.agentId, ags.map((a) => a.id))) : [];
    const notes = ags.length ? await this.db.select().from(agentNotes).where(inArray(agentNotes.agentId, ags.map((a) => a.id))) : [];
    return {
      format: FORMAT,
      device,
      at: new Date().toISOString(),
      conversations: convos.map((c) => ({ row: strip(c), messages: msgs.filter((m) => m.conversationId === c.id) })),
      projects: projs.map((p) => ({ row: strip(p), documents: docs.filter((d) => d.projectId === p.id).map(strip) })),
      agents: ags.map((a) => ({ row: strip(a), memories: mems.filter((m) => m.agentId === a.id), notes: notes.filter((n) => n.agentId === a.id) })),
      skills: (await this.db.select().from(skills).where(eq(skills.ownerId, ownerId))).map(strip),
      userMemories: (await this.db.select().from(userMemories).where(eq(userMemories.ownerId, ownerId))).map(strip),
      deletions: (await this.db.select().from(deletions).where(eq(deletions.ownerId, ownerId))).map(strip),
    };
  }

  /**
   * Newest wins, a whole chat, project or agent at a time: a chat that changed on two PCs keeps the
   * later version. Anything deleted after its last change stays deleted everywhere.
   */
  async merge(ownerId: string, theirs: Snapshot, report: SyncReport): Promise<void> {
    const db = this.db;
    const gone = new Map<string, number>();
    for (const d of [...theirs.deletions, ...(await db.select().from(deletions).where(eq(deletions.ownerId, ownerId)))]) {
      gone.set(`${d.kind}:${d.entityId}`, Math.max(gone.get(`${d.kind}:${d.entityId}`) ?? 0, time(d.deletedAt)));
    }
    for (const d of theirs.deletions) await recordDeletion(db, ownerId, d.kind, d.entityId).catch(() => {});
    const deletedSince = (kind: DeletedKind, id: string, changed: Date | string) => (gone.get(`${kind}:${id}`) ?? 0) >= time(changed);

    // Our own deletions win over older copies, and theirs remove our older rows.
    const removeIfGone = async <T extends { id: string; updatedAt?: Date; createdAt: Date }>(kind: DeletedKind, rows: T[], drop: (id: string) => Promise<unknown>) => {
      for (const r of rows) {
        if (deletedSince(kind, r.id, r.updatedAt ?? r.createdAt)) {
          await drop(r.id);
          report.deleted++;
        }
      }
    };
    await removeIfGone("conversation", await db.select().from(conversations).where(eq(conversations.ownerId, ownerId)), (id) => db.delete(conversations).where(eq(conversations.id, id)));
    await removeIfGone("project", await db.select().from(projects).where(eq(projects.ownerId, ownerId)), (id) => db.delete(projects).where(eq(projects.id, id)));
    await removeIfGone("agent", await db.select().from(agents).where(eq(agents.ownerId, ownerId)), (id) => db.delete(agents).where(eq(agents.id, id)));
    await removeIfGone("skill", await db.select().from(skills).where(eq(skills.ownerId, ownerId)), (id) => db.delete(skills).where(eq(skills.id, id)));

    /** Inserts or replaces one top-level row; returns whether it changed. Rows owned by someone else are never touched. */
    const adopt = async <T extends { id: string; updatedAt: Date }>(kind: DeletedKind, anyTable: typeof projects | typeof agents | typeof skills | typeof conversations, raw: T): Promise<boolean> => {
      // All four have id, ownerId and updatedAt; drizzle can't type a union of tables, so one stands for all.
      const table = anyTable as typeof projects;
      const row = revive(raw) as never as typeof projects.$inferInsert;
      if (deletedSince(kind, raw.id, raw.updatedAt)) return false;
      const [mine] = await db.select().from(table).where(eq(table.id, raw.id));
      if (mine && (mine.ownerId !== ownerId || time(mine.updatedAt) >= time(row.updatedAt))) return false;
      if (mine) {
        await db.update(table).set({ ...row, ownerId }).where(eq(table.id, raw.id));
        report.updated++;
      } else {
        await db.insert(table).values({ ...row, ownerId });
        report.added++;
      }
      return true;
    };

    for (const { row, documents } of theirs.projects) {
      if (!(await adopt("project", projects, row))) continue;
      await db.delete(projectDocuments).where(eq(projectDocuments.projectId, row.id));
      if (documents.length) await db.insert(projectDocuments).values(documents.map((d) => ({ ...revive(d), ownerId })));
    }
    for (const { row, memories, notes } of theirs.agents) {
      const [mine] = await db.select().from(agents).where(eq(agents.id, row.id));
      // A schedule runs only on the PC where it was set, or both would run it.
      const local = mine ? { routinePrompt: mine.routinePrompt, routineEveryHours: mine.routineEveryHours, routineNextAt: mine.routineNextAt } : { routinePrompt: null, routineEveryHours: null, routineNextAt: null };
      await adopt("agent", agents, { ...row, ...local });
      // Memories and notes are added to, not replaced: both PCs may have learned something.
      if (deletedSince("agent", row.id, row.updatedAt) || !(await db.select({ id: agents.id }).from(agents).where(and(eq(agents.id, row.id), eq(agents.ownerId, ownerId)))).length) continue;
      const known = new Set((await db.select({ id: agentMemories.id }).from(agentMemories).where(eq(agentMemories.agentId, row.id))).map((m) => m.id));
      const fresh = memories.filter((m) => !known.has(m.id) && !deletedSince("memory", m.id, m.createdAt));
      if (fresh.length) await db.insert(agentMemories).values(fresh.map(revive)).onConflictDoNothing();
      for (const n of notes) {
        if (deletedSince("note", n.id, n.updatedAt)) continue;
        const note = revive(n);
        const newer = { title: note.title, content: note.content, updatedAt: note.updatedAt };
        const [same] = await db.select({ id: agentNotes.id }).from(agentNotes).where(eq(agentNotes.id, note.id));
        if (same) await db.update(agentNotes).set(newer).where(and(eq(agentNotes.id, note.id), lt(agentNotes.updatedAt, note.updatedAt)));
        // The same title written on two PCs is one note; the later text wins.
        else await db.insert(agentNotes).values(note).onConflictDoUpdate({ target: [agentNotes.agentId, agentNotes.title], set: newer, setWhere: lt(agentNotes.updatedAt, note.updatedAt) });
      }
    }
    for (const row of theirs.skills) await adopt("skill", skills, row);
    for (const raw of theirs.userMemories ?? []) {
      const mem = revive(raw);
      if (deletedSince("userMemory", raw.id, raw.updatedAt)) continue;
      const [mine] = await db.select().from(userMemories).where(eq(userMemories.id, raw.id));
      if (mine && (mine.ownerId !== ownerId || time(mine.updatedAt) >= time(mem.updatedAt))) continue;
      if (mine) {
        await db.update(userMemories).set({ ...mem, ownerId }).where(eq(userMemories.id, raw.id));
        report.updated++;
      } else {
        await db.insert(userMemories).values({ ...mem, ownerId });
        report.added++;
      }
    }
    for (const { row, messages: msgs } of theirs.conversations) {
      // A chat can name a project or agent this PC deleted; it then stays, without it.
      const keep = async (id: string | null, anyTable: typeof projects | typeof agents) => {
        const table = anyTable as typeof projects;
        return id && (await db.select({ id: table.id }).from(table).where(and(eq(table.id, id), eq(table.ownerId, ownerId)))).length ? id : null;
      };
      const fixed = { ...row, projectId: await keep(row.projectId, projects), agentId: await keep(row.agentId, agents) };
      if (!(await adopt("conversation", conversations, fixed))) continue;
      await db.delete(messages).where(eq(messages.conversationId, row.id));
      for (let i = 0; i < msgs.length; i += 200) await db.insert(messages).values(msgs.slice(i, i + 200).map((m) => revive(m)));
    }
  }
}
