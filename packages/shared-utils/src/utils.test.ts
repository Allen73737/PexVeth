import { describe, expect, it } from "vitest";
import { backoffDelay, parseRetryAfter } from "./backoff";
import { redactSecrets, redactString } from "./redact";
import { createId, idTimestamp, isId } from "./ids";

describe("backoffDelay", () => {
  const opts = { baseMs: 100, maxMs: 2000 };

  it("stays within [0, ceiling) and grows exponentially", () => {
    expect(backoffDelay(0, opts, () => 0.999)).toBe(99);
    expect(backoffDelay(3, opts, () => 0.999)).toBe(799);
    expect(backoffDelay(0, opts, () => 0)).toBe(0);
  });

  it("caps at maxMs", () => {
    expect(backoffDelay(20, opts, () => 0.999)).toBe(1998);
  });

  it("rejects invalid input", () => {
    expect(() => backoffDelay(-1, opts)).toThrow(RangeError);
    expect(() => backoffDelay(1.5, opts)).toThrow(RangeError);
    expect(() => backoffDelay(0, { baseMs: 0, maxMs: 10 })).toThrow(RangeError);
  });
});

describe("parseRetryAfter", () => {
  it("parses delta-seconds", () => {
    expect(parseRetryAfter("3")).toBe(3000);
    expect(parseRetryAfter("1.5")).toBe(1500);
  });
  it("parses HTTP-date relative to now", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(parseRetryAfter("Thu, 01 Jan 2026 00:00:10 GMT", now)).toBe(10_000);
  });
  it("returns undefined for junk", () => {
    expect(parseRetryAfter(undefined)).toBeUndefined();
    expect(parseRetryAfter("")).toBeUndefined();
    expect(parseRetryAfter("soon")).toBeUndefined();
  });
});

describe("redactSecrets", () => {
  it("redacts secret-named keys at any depth", () => {
    const input = {
      headers: { Authorization: "Bearer abcdefghijkl", "x-api-key": "k", accept: "json" },
      body: { password: "hunter2", nested: [{ refresh_token: "r" }] },
    };
    const out = redactSecrets(input);
    expect(out.headers.Authorization).toBe("[REDACTED]");
    expect(out.headers["x-api-key"]).toBe("[REDACTED]");
    expect(out.headers.accept).toBe("json");
    expect(out.body.password).toBe("[REDACTED]");
    expect(out.body.nested[0]?.refresh_token).toBe("[REDACTED]");
    expect(input.body.password).toBe("hunter2"); // not mutated
  });

  it("redacts secret-shaped values in free text", () => {
    const s = redactString("failed with key gsk_ABCDEFGHIJKLMNOPQRST and pv_live_abcdefghijklmnop1234");
    expect(s).not.toContain("gsk_");
    expect(s).not.toContain("pv_live_");
  });

  it("handles cycles", () => {
    const a: Record<string, unknown> = { name: "a" };
    a.self = a;
    const out = redactSecrets(a) as Record<string, unknown>;
    expect(out.self).toBe(out);
  });
});

describe("ids", () => {
  it("creates prefixed, valid, sortable ids", () => {
    const a = createId("user", 1_000);
    const b = createId("user", 2_000);
    expect(isId(a, "user")).toBe(true);
    expect(isId(a, "project")).toBe(false);
    expect(a < b).toBe(true);
    expect(idTimestamp(a)).toBe(1_000);
  });

  it("is unique across many calls", () => {
    const set = new Set(Array.from({ length: 5000 }, () => createId("message")));
    expect(set.size).toBe(5000);
  });

  it("rejects malformed ids", () => {
    expect(isId("usr_short")).toBe(false);
    expect(isId("USR_01JDQ8R4X3B7G0Q8ZK9W2N5M1T")).toBe(false);
    expect(idTimestamp("nope")).toBeUndefined();
  });
});
