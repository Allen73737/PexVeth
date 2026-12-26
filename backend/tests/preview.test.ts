import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./helpers";

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(() => ctx.close());

it("serves an isolated page that reaches the internet only when asked", async () => {
  const policy = async (url: string) => {
    const res = await ctx.app.inject({ method: "GET", url });
    expect(res.statusCode).toBe(200);
    return String(res.headers["content-security-policy"]);
  };
  const closed = await policy("/preview");
  expect(closed).toContain("sandbox allow-scripts;");
  expect(closed).toContain("connect-src 'none'");
  expect(closed).toMatch(/frame-ancestors .*http:\/\/tauri\.localhost/);
  expect(closed).not.toContain("https:");
  expect(await policy("/preview?net=yes")).toBe(closed);
  const open = await policy("/preview?net=1");
  expect(open).toContain("connect-src https:");
  // Never the engine or anything else on this PC.
  expect(open.split("frame-ancestors")[0]).not.toContain("http:");
});
