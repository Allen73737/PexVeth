import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuthResponseSchema,
  DeviceSyncStateResponseSchema,
  PairCodeResponseSchema,
} from "@pexveth/api-contracts";
import { createTestContext, type TestContext } from "./helpers";

let ctx: TestContext;
let alice: { authorization: string };
let bob: { authorization: string };

const register = async (email: string) => {
  const res = await ctx.app.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: { email, password: "a-strong-password-1", device: { name: "PC", platform: "windows" } },
  });
  return { authorization: `Bearer ${AuthResponseSchema.parse(res.json()).tokens.accessToken}` };
};

beforeAll(async () => {
  ctx = await createTestContext();
  alice = await register("sync-alice@example.com");
  bob = await register("sync-bob@example.com");
});

afterAll(async () => {
  await ctx.close();
});

describe("live device sync & phone/web pairing", () => {
  it("pairs a phone with a single-use code and rejects replay", async () => {
    const codeRes = await ctx.app.inject({ method: "POST", url: "/v1/device-sync/pair-code", headers: alice });
    expect(codeRes.statusCode).toBe(200);
    expect(codeRes.headers["cache-control"]).toBe("no-store");
    const pair = PairCodeResponseSchema.parse(codeRes.json());
    expect(pair.code).toMatch(/^PV-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(pair.companionPath).toContain("/companion#code=");

    const paired = await ctx.app.inject({
      method: "POST",
      url: "/v1/device-sync/pair",
      payload: { code: pair.code.toLowerCase(), device: { name: "My iPhone", platform: "web" } },
    });
    expect(paired.statusCode).toBe(200);
    const phoneAuth = AuthResponseSchema.parse(paired.json());
    expect(phoneAuth.user.email).toBe("sync-alice@example.com");

    // Replay must fail.
    const replay = await ctx.app.inject({
      method: "POST",
      url: "/v1/device-sync/pair",
      payload: { code: pair.code, device: { name: "Attacker", platform: "web" } },
    });
    expect(replay.statusCode).toBe(401);

    // Phone session works against authenticated routes.
    const me = await ctx.app.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${phoneAuth.tokens.accessToken}` } });
    expect(me.statusCode).toBe(200);
  });

  it("syncs live Studio coding snapshots and blocks cross-account device hijacking", async () => {
    const beat = await ctx.app.inject({
      method: "PUT",
      url: "/v1/device-sync/heartbeat",
      headers: alice,
      payload: {
        deviceId: "dev_alice_pc",
        deviceName: "Alice Desktop",
        platform: "windows",
        activeWorkspace: "studio",
        activeConversationId: "cnv_123",
        studioSnapshot: {
          projectName: "PexVeth",
          activePath: "src/app.ts",
          tabs: [{ path: "src/app.ts", content: "export const ok = true;\n", modified: true }],
          assistantMessages: [{ id: "m1", role: "user", content: "Add tests" }],
          lastRun: { command: "pnpm test", output: "All passed", exitCode: 0, running: false, dir: "" },
        },
      },
    });
    expect(beat.statusCode).toBe(200);

    // Bob cannot hijack Alice's deviceId or see her devices.
    const hijack = await ctx.app.inject({
      method: "PUT",
      url: "/v1/device-sync/heartbeat",
      headers: bob,
      payload: { deviceId: "dev_alice_pc", deviceName: "Evil", platform: "web", activeWorkspace: "chat" },
    });
    expect(hijack.statusCode).toBe(403);
    expect(DeviceSyncStateResponseSchema.parse((await ctx.app.inject({ method: "GET", url: "/v1/device-sync/state", headers: bob })).json()).devices).toHaveLength(0);

    // Alice sees her synced Studio coding state.
    const state = DeviceSyncStateResponseSchema.parse((await ctx.app.inject({ method: "GET", url: "/v1/device-sync/state", headers: alice })).json());
    expect(state.devices[0]?.studioSnapshot?.activePath).toBe("src/app.ts");
    expect(state.devices[0]?.studioSnapshot?.tabs[0]?.content).toContain("export const ok = true;");
  });

  it("queues safe remote continuation commands and rejects path traversal edits", async () => {
    const bad = await ctx.app.inject({
      method: "POST",
      url: "/v1/device-sync/commands",
      headers: alice,
      payload: { kind: "studio_edit", payload: { path: "../../etc/passwd", content: "nope" }, fromDevice: "Phone" },
    });
    expect(bad.statusCode).toBe(400);

    const okEdit = await ctx.app.inject({
      method: "POST",
      url: "/v1/device-sync/commands",
      headers: alice,
      payload: { targetDeviceId: "dev_alice_pc", kind: "studio_edit", payload: { path: "src/app.ts", content: "export const ok = 2;\n" }, fromDevice: "My Phone" },
    });
    expect(okEdit.statusCode).toBe(201);
    const cmdId = (okEdit.json() as { command: { id: string } }).command.id;

    const pending = DeviceSyncStateResponseSchema.parse((await ctx.app.inject({ method: "GET", url: "/v1/device-sync/state", headers: alice })).json()).commands;
    expect(pending.some((c) => c.id === cmdId && c.kind === "studio_edit")).toBe(true);

    // Bob cannot update Alice's command.
    expect((await ctx.app.inject({ method: "PATCH", url: `/v1/device-sync/commands/${cmdId}`, headers: bob, payload: { status: "applied" } })).statusCode).toBe(404);
    expect((await ctx.app.inject({ method: "PATCH", url: `/v1/device-sync/commands/${cmdId}`, headers: alice, payload: { status: "applied" } })).statusCode).toBe(200);
    expect(DeviceSyncStateResponseSchema.parse((await ctx.app.inject({ method: "GET", url: "/v1/device-sync/state", headers: alice })).json()).commands).toHaveLength(0);
  });

  it("serves the mobile Companion web app at /companion and /sync", async () => {
    for (const url of ["/companion", "/sync"]) {
      const res = await ctx.app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("text/html");
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.body).toContain("PexVeth Companion");
    }
  });
});
