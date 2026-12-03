import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Access tokens: `pva.<payload b64url>.<HMAC-SHA256 b64url>`; stateless and short-lived.
 * Refresh tokens: `pvr_<32 random bytes b64url>`; opaque, stored only as a SHA-256 digest.
 */
export interface AccessClaims {
  /** user id */
  sub: string;
  /** session id */
  sid: string;
  /** issued at, unix seconds */
  iat: number;
  /** expiry, unix seconds */
  exp: number;
}

const ACCESS_PREFIX = "pva";
const REFRESH_PREFIX = "pvr_";

export class TokenSigner {
  private readonly key: Buffer;

  constructor(secret: string) {
    this.key = Buffer.from(secret, "utf8");
  }

  private sign(data: string): string {
    return createHmac("sha256", this.key).update(data).digest("base64url");
  }

  issueAccess(claims: AccessClaims): string {
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    return `${ACCESS_PREFIX}.${payload}.${this.sign(`${ACCESS_PREFIX}.${payload}`)}`;
  }

  /** Returns the claims, or null when the token is malformed, forged or expired. */
  verifyAccess(token: string, nowSeconds = Math.floor(Date.now() / 1000)): AccessClaims | null {
    const parts = token.split(".");
    if (parts.length !== 3 || parts[0] !== ACCESS_PREFIX) return null;
    const [, payload = "", signature = ""] = parts;
    const expected = Buffer.from(this.sign(`${ACCESS_PREFIX}.${payload}`));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    try {
      const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<AccessClaims>;
      if (typeof claims.sub !== "string" || typeof claims.sid !== "string") return null;
      if (typeof claims.exp !== "number" || typeof claims.iat !== "number") return null;
      if (claims.exp <= nowSeconds) return null;
      return claims as AccessClaims;
    } catch {
      return null;
    }
  }
}

export function generateRefreshToken(): string {
  return REFRESH_PREFIX + randomBytes(32).toString("base64url");
}

export function digestToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateEphemeralSecret(): string {
  return randomBytes(48).toString("base64url");
}
