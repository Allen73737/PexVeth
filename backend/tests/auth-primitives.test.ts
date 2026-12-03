import { describe, expect, it } from "vitest";
import { hashPassword, needsRehash, verifyPassword } from "../auth/passwords";
import { AttemptLimiter } from "../auth/rate-limiter";
import { TokenSigner, digestToken, generateRefreshToken } from "../auth/tokens";

describe("passwords", () => {
  it("hashes with a random salt and verifies", async () => {
    const a = await hashPassword("correct horse battery");
    const b = await hashPassword("correct horse battery");
    expect(a).not.toBe(b);
    expect(a.startsWith("scrypt$32768$8$1$")).toBe(true);
    expect(a).not.toContain("correct horse");
    expect(await verifyPassword("correct horse battery", a)).toBe(true);
    expect(await verifyPassword("correct horse battery!", a)).toBe(false);
  });

  it("rejects malformed hashes and flags weak parameters for rehash", async () => {
    expect(await verifyPassword("x", "not-a-hash")).toBe(false);
    expect(await verifyPassword("x", "scrypt$abc$8$1$AA$AA")).toBe(false);
    expect(needsRehash("scrypt$1024$8$1$AA$AA")).toBe(true);
    expect(needsRehash(await hashPassword("whatever-password"))).toBe(false);
  });
});

describe("tokens", () => {
  const signer = new TokenSigner("k".repeat(40));
  const claims = { sub: "usr_1", sid: "ses_1", iat: 1000, exp: 2000 };

  it("round-trips a valid access token", () => {
    expect(signer.verifyAccess(signer.issueAccess(claims), 1500)).toEqual(claims);
  });

  it("rejects expired, forged, re-signed and malformed tokens", () => {
    const token = signer.issueAccess(claims);
    expect(signer.verifyAccess(token, 2000)).toBeNull();
    const [p, payload, sig] = token.split(".");
    const tampered = Buffer.from(JSON.stringify({ ...claims, sub: "usr_2" })).toString("base64url");
    expect(signer.verifyAccess(`${p}.${tampered}.${sig}`, 1500)).toBeNull();
    expect(new TokenSigner("z".repeat(40)).verifyAccess(token, 1500)).toBeNull();
    expect(signer.verifyAccess(`${p}.${payload}`, 1500)).toBeNull();
    expect(signer.verifyAccess("garbage", 1500)).toBeNull();
  });

  it("generates unique refresh tokens and stable digests", () => {
    const a = generateRefreshToken();
    expect(a).toMatch(/^pvr_[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(generateRefreshToken());
    expect(digestToken(a)).toBe(digestToken(a));
    expect(digestToken(a)).toHaveLength(64);
  });
});

describe("AttemptLimiter", () => {
  it("limits after max failures and recovers after the window", () => {
    let t = 0;
    const limiter = new AttemptLimiter(3, 10_000, () => t);
    for (let i = 0; i < 3; i++) limiter.recordFailure("k");
    expect(limiter.retryAfter("k")).toBe(10);
    expect(limiter.retryAfter("other")).toBe(0);
    t = 10_000;
    expect(limiter.retryAfter("k")).toBe(0);
  });

  it("reset clears the counter", () => {
    const limiter = new AttemptLimiter(1, 10_000);
    limiter.recordFailure("k");
    limiter.reset("k");
    expect(limiter.retryAfter("k")).toBe(0);
  });
});
