import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createId } from "@pexveth/shared-utils";
import { loadConfig } from "../core/config";
import { createDatabase, queryRows, type DatabaseHandle } from "../database/client";
import { devices, sessions, users } from "../database/schema";

let handle: DatabaseHandle;
beforeAll(async () => {
  handle = await createDatabase(loadConfig({ NODE_ENV: "test", PGLITE_DATA_DIR: "memory://" }));
  await handle.migrate();
});
afterAll(async () => {
  await handle.close();
});

describe("migrations", () => {
  it("create the identity tables", async () => {
    const rows = await queryRows<{ table_name: string }>(
      handle.db,
      sql`select table_name from information_schema.tables where table_schema = 'public' order by table_name`,
    );
    const names = rows.map((r) => r.table_name);
    expect(names).toEqual(expect.arrayContaining(["users", "sessions", "devices", "audit_events"]));
  });

  it("are idempotent (re-running is a no-op)", async () => {
    await expect(handle.migrate()).resolves.toBeUndefined();
  });
});

describe("identity constraints", () => {
  it("enforces case-insensitive unique email", async () => {
    await handle.db.insert(users).values({ id: createId("user"), email: "Ada@Example.com" });
    await expect(handle.db.insert(users).values({ id: createId("user"), email: "ada@example.com" })).rejects.toThrow();
  });

  it("cascades sessions and devices when a user is deleted", async () => {
    const userId = createId("user");
    const deviceId = createId("device");
    await handle.db.insert(users).values({ id: userId, email: `${userId}@example.com` });
    await handle.db.insert(devices).values({ id: deviceId, userId, name: "Desk", platform: "windows" });
    await handle.db.insert(sessions).values({
      id: createId("session"),
      userId,
      deviceId,
      refreshTokenDigest: `digest-${userId}`,
      expiresAt: new Date(Date.now() + 60_000),
    });

    await handle.db.delete(users).where(eq(users.id, userId));

    expect(await handle.db.select().from(sessions).where(eq(sessions.userId, userId))).toHaveLength(0);
    expect(await handle.db.select().from(devices).where(eq(devices.userId, userId))).toHaveLength(0);
  });

  it("rejects sessions for unknown users", async () => {
    await expect(
      handle.db.insert(sessions).values({
        id: createId("session"),
        userId: "usr_DOESNOTEXIST0000000000000",
        refreshTokenDigest: "orphan",
        expiresAt: new Date(),
      }),
    ).rejects.toThrow();
  });
});
