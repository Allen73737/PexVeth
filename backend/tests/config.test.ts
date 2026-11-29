import { describe, expect, it } from "vitest";
import { loadConfig } from "../core/config";

describe("loadConfig", () => {
  it("applies safe defaults (loopback bind, pglite, 1 MiB body limit)", () => {
    const cfg = loadConfig({});
    expect(cfg.HOST).toBe("127.0.0.1");
    expect(cfg.PORT).toBe(7410);
    expect(cfg.DATABASE_DRIVER).toBe("pglite");
    expect(cfg.BODY_LIMIT_BYTES).toBe(1_048_576);
    expect(cfg.CORS_ORIGINS).toContain("http://tauri.localhost");
  });

  it("requires DATABASE_URL for postgres", () => {
    expect(() => loadConfig({ DATABASE_DRIVER: "postgres" })).toThrow(/DATABASE_URL/);
  });

  it("refuses pglite in production", () => {
    expect(() => loadConfig({ NODE_ENV: "production", DATABASE_URL: "postgres://x@h/db" })).toThrow(/pglite/);
  });

  it("lists every problem at once", () => {
    expect(() => loadConfig({ PORT: "99999", LOG_LEVEL: "loud" })).toThrow(/PORT[\s\S]*LOG_LEVEL|LOG_LEVEL[\s\S]*PORT/);
  });
});
