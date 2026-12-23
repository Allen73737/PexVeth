import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import type {
  CreateSyncCommandRequest,
  DeviceHeartbeatRequest,
  SyncCommand,
  SyncedDevice,
  UpdateSyncCommandRequest,
} from "@pexveth/api-contracts";
import { createId } from "@pexveth/shared-utils";
import { AppError } from "../../core/errors";
import type { Database } from "../../database/client";
import { deviceSessions, syncCommands, syncPairCodes } from "../../database/schema";

const PAIR_CODE_TTL_MS = 10 * 60_000;
const PAIR_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const hashCode = (normalized: string) => createHash("sha256").update(`pexveth-pair:${normalized}`).digest("hex");
const normalizeCode = (raw: string) => raw.toUpperCase().replace(/[^A-Z0-9]/g, "");

function generateCode(): string {
  const bytes = randomBytes(8);
  const chars = Array.from(bytes, (b) => PAIR_ALPHABET[b % PAIR_ALPHABET.length]!).join("");
  return `PV-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

function isSafeRelativePath(raw: string): boolean {
  const p = raw.trim().replace(/\\/g, "/");
  return !!p && !p.startsWith("/") && !/^[a-z]:/i.test(p) && p.split("/").every((seg) => seg !== ".." && seg !== "");
}

const toDevice = (r: typeof deviceSessions.$inferSelect): SyncedDevice => ({
  id: r.id,
  deviceName: r.deviceName,
  platform: r.platform,
  activeWorkspace: r.activeWorkspace,
  activeConversationId: r.activeConversationId,
  studioSnapshot: r.studioSnapshot ?? null,
  updatedAt: r.updatedAt.toISOString(),
  lastSeenAt: r.lastSeenAt.toISOString(),
});

const toCommand = (r: typeof syncCommands.$inferSelect): SyncCommand => ({
  id: r.id,
  targetDeviceId: r.targetDeviceId,
  kind: r.kind,
  payload: r.payload,
  status: r.status,
  fromDevice: r.fromDevice,
  createdAt: r.createdAt.toISOString(),
  handledAt: r.handledAt?.toISOString() ?? null,
});

/**
 * Live cross-device session sync, single-use phone/web pairing, and remote continuation commands.
 * Never carries API keys, passwords, MCP configs, or arbitrary shell execution commands.
 */
export class DeviceSyncService {
  constructor(
    private readonly db: Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async heartbeat(ownerId: string, input: DeviceHeartbeatRequest): Promise<SyncedDevice> {
    const now = this.now();
    const [existing] = await this.db.select({ ownerId: deviceSessions.ownerId }).from(deviceSessions).where(eq(deviceSessions.id, input.deviceId));
    if (existing && existing.ownerId !== ownerId) {
      throw new AppError("forbidden", "Device identifier belongs to another account");
    }
    const [row] = await this.db
      .insert(deviceSessions)
      .values({
        id: input.deviceId,
        ownerId,
        deviceName: input.deviceName,
        platform: input.platform,
        activeWorkspace: input.activeWorkspace,
        activeConversationId: input.activeConversationId ?? null,
        studioSnapshot: input.studioSnapshot ?? null,
        updatedAt: now,
        lastSeenAt: now,
      })
      .onConflictDoUpdate({
        target: deviceSessions.id,
        set: {
          deviceName: input.deviceName,
          platform: input.platform,
          activeWorkspace: input.activeWorkspace,
          activeConversationId: input.activeConversationId ?? null,
          ...(input.studioSnapshot !== undefined ? { studioSnapshot: input.studioSnapshot } : {}),
          updatedAt: now,
          lastSeenAt: now,
        },
      })
      .returning();
    if (!row) throw new AppError("internal_error", "Could not save device state");
    return toDevice(row);
  }

  async state(ownerId: string): Promise<{ devices: SyncedDevice[]; commands: SyncCommand[] }> {
    const [devs, cmds] = await Promise.all([
      this.db.select().from(deviceSessions).where(eq(deviceSessions.ownerId, ownerId)).orderBy(desc(deviceSessions.lastSeenAt)).limit(20),
      this.db
        .select()
        .from(syncCommands)
        .where(and(eq(syncCommands.ownerId, ownerId), eq(syncCommands.status, "pending")))
        .orderBy(desc(syncCommands.createdAt))
        .limit(50),
    ]);
    return { devices: devs.map(toDevice), commands: cmds.map(toCommand) };
  }

  async createPairCode(ownerId: string): Promise<{ code: string; expiresAt: string; companionPath: string }> {
    const code = generateCode();
    const expiresAt = new Date(this.now().getTime() + PAIR_CODE_TTL_MS);
    await this.db.insert(syncPairCodes).values({
      id: createId("pairCode"),
      ownerId,
      codeHash: hashCode(normalizeCode(code)),
      expiresAt,
    });
    return { code, expiresAt: expiresAt.toISOString(), companionPath: `/companion#code=${encodeURIComponent(code)}` };
  }

  /** Atomically consumes a single-use unexpired pairing code and returns its ownerId. */
  async consumePairCode(rawCode: string): Promise<string> {
    const norm = normalizeCode(rawCode);
    if (norm.length < 8) throw new AppError("unauthenticated", "Invalid or expired pairing code");
    const hash = hashCode(norm);
    const now = this.now();
    const [used] = await this.db
      .update(syncPairCodes)
      .set({ usedAt: now })
      .where(and(eq(syncPairCodes.codeHash, hash), isNull(syncPairCodes.usedAt), gt(syncPairCodes.expiresAt, now)))
      .returning({ ownerId: syncPairCodes.ownerId });
    if (!used) throw new AppError("unauthenticated", "Invalid or expired pairing code");
    return used.ownerId;
  }

  async createCommand(ownerId: string, input: CreateSyncCommandRequest): Promise<SyncCommand> {
    if (input.kind === "studio_prompt" && !input.payload.prompt?.trim()) {
      throw new AppError("validation_failed", "Provide a prompt to send to Studio");
    }
    if (input.kind === "studio_edit") {
      if (!input.payload.path || !isSafeRelativePath(input.payload.path)) {
        throw new AppError("validation_failed", "Provide a valid relative workspace file path");
      }
      if (input.payload.content === undefined) {
        throw new AppError("validation_failed", "Provide updated file content");
      }
    }
    if (input.kind === "open_chat" && !input.payload.conversationId?.trim()) {
      throw new AppError("validation_failed", "Provide a conversationId to open");
    }
    const [row] = await this.db
      .insert(syncCommands)
      .values({
        id: createId("syncCmd"),
        ownerId,
        targetDeviceId: input.targetDeviceId ?? null,
        kind: input.kind,
        payload: input.payload,
        status: "pending",
        fromDevice: input.fromDevice ?? "Web / Phone",
      })
      .returning();
    if (!row) throw new AppError("internal_error", "Could not queue command");
    return toCommand(row);
  }

  async updateCommand(ownerId: string, id: string, patch: UpdateSyncCommandRequest): Promise<SyncCommand> {
    const [row] = await this.db
      .update(syncCommands)
      .set({ status: patch.status, handledAt: this.now() })
      .where(and(eq(syncCommands.id, id), eq(syncCommands.ownerId, ownerId)))
      .returning();
    if (!row) throw new AppError("not_found", "Command not found");
    return toCommand(row);
  }
}
