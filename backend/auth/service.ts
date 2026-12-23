import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import type {
  AuthResponse,
  AuthTokens,
  DeviceInfo,
  LoginRequest,
  RegisterRequest,
  SessionSummary,
  UserProfile,
} from "@pexveth/api-contracts";
import { createId, redactSecrets } from "@pexveth/shared-utils";
import type { Config } from "../core/config";
import { AppError } from "../core/errors";
import type { Database } from "../database/client";
import { auditEvents, devices, sessions, users } from "../database/schema";
import { getDummyHash, hashPassword, needsRehash, verifyPassword } from "./passwords";
import { AttemptLimiter } from "./rate-limiter";
import { TokenSigner, digestToken, generateEphemeralSecret, generateRefreshToken, type AccessClaims } from "./tokens";

export interface RequestMeta {
  ip: string;
}

export interface AuthContext {
  userId: string;
  sessionId: string;
}

type UserRow = typeof users.$inferSelect;

const INVALID_CREDENTIALS = "Email or password is incorrect";

export class AuthService {
  private readonly signer: TokenSigner;
  private readonly limiter: AttemptLimiter;
  /** True when no AUTH_TOKEN_SECRET was configured (dev/test only; enforced by config). */
  readonly ephemeralSecret: boolean;

  constructor(
    private readonly db: Database,
    private readonly config: Config,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.ephemeralSecret = !config.AUTH_TOKEN_SECRET;
    this.signer = new TokenSigner(config.AUTH_TOKEN_SECRET ?? generateEphemeralSecret());
    this.limiter = new AttemptLimiter(config.AUTH_MAX_ATTEMPTS, config.AUTH_ATTEMPT_WINDOW_SECONDS * 1000);
  }

  async register(input: RegisterRequest, meta: RequestMeta): Promise<AuthResponse> {
    const existing = await this.findUserByEmail(input.email);
    if (existing) throw new AppError("conflict", "An account with this email already exists");

    const passwordHash = await hashPassword(input.password);
    const user: typeof users.$inferInsert = {
      id: createId("user"),
      email: input.email,
      displayName: input.displayName ?? null,
      passwordHash,
    };
    try {
      await this.db.insert(users).values(user);
    } catch (err) {
      // Concurrent registration lost the race on the unique lower(email) index.
      if (isUniqueViolation(err)) throw new AppError("conflict", "An account with this email already exists");
      throw err;
    }
    const row = await this.requireUser(user.id);
    const tokens = await this.openSession(row.id, input.device);
    await this.audit(row.id, "auth.register", meta, { sessionId: tokens.sessionId });
    return { user: toProfile(row), tokens };
  }

  async login(input: LoginRequest, meta: RequestMeta): Promise<AuthResponse> {
    const limitKey = `${input.email}|${meta.ip}`;
    const wait = this.limiter.retryAfter(limitKey);
    if (wait > 0) {
      throw new AppError("rate_limited", "Too many sign-in attempts. Try again later.", { retryAfterSeconds: wait });
    }

    const row = await this.findUserByEmail(input.email);
    const ok = row?.passwordHash
      ? await verifyPassword(input.password, row.passwordHash)
      : (await verifyPassword(input.password, await getDummyHash()), false);

    if (!row || !ok) {
      this.limiter.recordFailure(limitKey);
      await this.audit(row?.id ?? null, "auth.login_failed", meta, {});
      throw new AppError("unauthenticated", INVALID_CREDENTIALS);
    }

    this.limiter.reset(limitKey);
    if (row.passwordHash && needsRehash(row.passwordHash)) {
      await this.db
        .update(users)
        .set({ passwordHash: await hashPassword(input.password), updatedAt: this.now() })
        .where(eq(users.id, row.id));
    }
    const tokens = await this.openSession(row.id, input.device);
    await this.audit(row.id, "auth.login", meta, { sessionId: tokens.sessionId });
    return { user: toProfile(row), tokens };
  }

  /** Issues a normal session for a user who proved identity via a single-use device pairing code. */
  async issueSessionForUser(userId: string, device: DeviceInfo, meta: RequestMeta): Promise<AuthResponse> {
    const row = await this.requireUser(userId);
    const tokens = await this.openSession(row.id, device);
    await this.audit(row.id, "auth.device_paired", meta, { sessionId: tokens.sessionId, platform: device.platform });
    return { user: toProfile(row), tokens };
  }

  /** Rotates the refresh token. A replayed (already rotated) token revokes the session. */
  async refresh(refreshToken: string, meta: RequestMeta): Promise<AuthResponse> {
    const digest = digestToken(refreshToken);
    const now = this.now();

    const [current] = await this.db.select().from(sessions).where(eq(sessions.refreshTokenDigest, digest)).limit(1);
    if (!current) {
      const [replayed] = await this.db
        .select()
        .from(sessions)
        .where(eq(sessions.previousRefreshTokenDigest, digest))
        .limit(1);
      if (replayed && !replayed.revokedAt) {
        await this.db.update(sessions).set({ revokedAt: now }).where(eq(sessions.id, replayed.id));
        await this.audit(replayed.userId, "auth.refresh_reuse_detected", meta, { sessionId: replayed.id });
      }
      throw new AppError("unauthenticated", "Session expired. Sign in again.");
    }
    if (current.revokedAt || current.expiresAt <= now) {
      throw new AppError("unauthenticated", "Session expired. Sign in again.");
    }

    const next = generateRefreshToken();
    const refreshExpiresAt = this.refreshExpiry();
    // Conditional update: only one concurrent refresh with the same token can win.
    const updated = await this.db
      .update(sessions)
      .set({
        refreshTokenDigest: digestToken(next),
        previousRefreshTokenDigest: digest,
        expiresAt: refreshExpiresAt,
        lastSeenAt: now,
      })
      .where(and(eq(sessions.id, current.id), eq(sessions.refreshTokenDigest, digest), isNull(sessions.revokedAt)))
      .returning({ id: sessions.id });
    if (updated.length === 0) throw new AppError("unauthenticated", "Session expired. Sign in again.");

    if (current.deviceId) await this.db.update(devices).set({ lastSeenAt: now }).where(eq(devices.id, current.deviceId));
    const row = await this.requireUser(current.userId);
    return {
      user: toProfile(row),
      tokens: this.tokensFor(row.id, current.id, next, refreshExpiresAt),
    };
  }

  async logout(ctx: AuthContext, meta: RequestMeta): Promise<void> {
    await this.revokeSession(ctx.userId, ctx.sessionId);
    await this.audit(ctx.userId, "auth.logout", meta, { sessionId: ctx.sessionId });
  }

  /** Resolves a bearer token to an active session, or throws `unauthenticated`. */
  async authenticate(accessToken: string): Promise<AuthContext> {
    const claims: AccessClaims | null = this.signer.verifyAccess(accessToken, Math.floor(this.now().getTime() / 1000));
    if (!claims) throw new AppError("unauthenticated", "Sign in to continue");
    // Revocation must take effect immediately, so the session row is checked on every request.
    const [row] = await this.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        and(
          eq(sessions.id, claims.sid),
          eq(sessions.userId, claims.sub),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, this.now()),
        ),
      )
      .limit(1);
    if (!row) throw new AppError("unauthenticated", "Session expired. Sign in again.");
    return { userId: claims.sub, sessionId: claims.sid };
  }

  async me(ctx: AuthContext): Promise<UserProfile> {
    return toProfile(await this.requireUser(ctx.userId));
  }

  async listSessions(ctx: AuthContext): Promise<SessionSummary[]> {
    const rows = await this.db
      .select({ session: sessions, device: devices })
      .from(sessions)
      .leftJoin(devices, eq(devices.id, sessions.deviceId))
      .where(and(eq(sessions.userId, ctx.userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, this.now())))
      .orderBy(desc(sessions.createdAt));
    return rows.map(({ session, device }) => ({
      id: session.id,
      current: session.id === ctx.sessionId,
      device: device ? { name: device.name, platform: device.platform, appVersion: device.appVersion } : null,
      createdAt: session.createdAt.toISOString(),
      lastSeenAt: session.lastSeenAt?.toISOString() ?? null,
      expiresAt: session.expiresAt.toISOString(),
    }));
  }

  async revokeSession(userId: string, sessionId: string, meta?: RequestMeta): Promise<void> {
    const revoked = await this.db
      .update(sessions)
      .set({ revokedAt: this.now() })
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId), isNull(sessions.revokedAt)))
      .returning({ id: sessions.id });
    if (revoked.length === 0) throw new AppError("not_found", "Session not found");
    if (meta) await this.audit(userId, "auth.session_revoked", meta, { sessionId });
  }

  // -------------------------------------------------------------------------

  private async openSession(userId: string, device: DeviceInfo): Promise<AuthTokens> {
    const now = this.now();
    const deviceId = createId("device");
    await this.db.insert(devices).values({
      id: deviceId,
      userId,
      name: device.name,
      platform: device.platform,
      appVersion: device.appVersion ?? null,
      lastSeenAt: now,
    });
    const sessionId = createId("session");
    const refreshToken = generateRefreshToken();
    const refreshExpiresAt = this.refreshExpiry();
    await this.db.insert(sessions).values({
      id: sessionId,
      userId,
      deviceId,
      refreshTokenDigest: digestToken(refreshToken),
      expiresAt: refreshExpiresAt,
      lastSeenAt: now,
    });
    return this.tokensFor(userId, sessionId, refreshToken, refreshExpiresAt);
  }

  private tokensFor(userId: string, sessionId: string, refreshToken: string, refreshExpiresAt: Date): AuthTokens {
    const iat = Math.floor(this.now().getTime() / 1000);
    const exp = iat + this.config.ACCESS_TOKEN_TTL_SECONDS;
    return {
      accessToken: this.signer.issueAccess({ sub: userId, sid: sessionId, iat, exp }),
      accessTokenExpiresAt: new Date(exp * 1000).toISOString(),
      refreshToken,
      refreshTokenExpiresAt: refreshExpiresAt.toISOString(),
      sessionId,
    };
  }

  private refreshExpiry(): Date {
    return new Date(this.now().getTime() + this.config.REFRESH_TOKEN_TTL_DAYS * 86_400_000);
  }

  private async findUserByEmail(email: string): Promise<UserRow | undefined> {
    const [row] = await this.db
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = ${email.toLowerCase()}`)
      .limit(1);
    return row;
  }

  private async requireUser(id: string): Promise<UserRow> {
    const [row] = await this.db.select().from(users).where(eq(users.id, id)).limit(1);
    if (!row) throw new AppError("unauthenticated", "Account no longer exists");
    return row;
  }

  private async audit(userId: string | null, action: string, meta: RequestMeta, metadata: Record<string, unknown>) {
    await this.db.insert(auditEvents).values({
      id: createId("audit"),
      userId,
      actor: "user",
      action,
      metadata: redactSecrets(metadata),
      ip: meta.ip,
    });
  }
}

function toProfile(row: UserRow): UserProfile {
  return { id: row.id, email: row.email, displayName: row.displayName, createdAt: row.createdAt.toISOString() };
}

function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: unknown; cause?: { code?: unknown } })?.code ?? (err as { cause?: { code?: unknown } })?.cause?.code;
  return code === "23505";
}
