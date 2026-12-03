import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema, renderSkill, skillVariables, SkillListResponseSchema, SkillResponseSchema } from "@pexveth/api-contracts";
import { createTestContext, type TestContext } from "./helpers";

let ctx: TestContext;
let token: string;
let other: string;

async function register(email: string) {
  const res = await ctx.app.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: { email, password: "a-strong-password-1", device: { name: "t", platform: "web" } },
  });
  return AuthResponseSchema.parse(res.json()).tokens.accessToken;
}

beforeAll(async () => {
  ctx = await createTestContext();
  token = await register("skills@example.com");
  other = await register("skills-other@example.com");
});
afterAll(async () => ctx.close());

const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object, t = token) =>
  ctx.app.inject({ method, url, headers: { authorization: `Bearer ${t}` }, ...(payload ? { payload } : {}) });

describe("skill templates", () => {
  it("finds variables in order and fills them in", () => {
    const t = "Review {{ language }} code for {{focus}}. Language again: {{language}}. Not a var: {{1x}}";
    expect(skillVariables(t)).toEqual(["language", "focus"]);
    expect(renderSkill(t, { language: "Rust", focus: "safety" })).toBe("Review Rust code for safety. Language again: Rust. Not a var: {{1x}}");
    expect(renderSkill("Hi {{name}}", {})).toBe("Hi {{name}}");
  });
});

describe("skills API", () => {
  it("creates, lists by use, records uses, edits and deletes", async () => {
    const a = SkillResponseSchema.parse(
      (await call("POST", "/v1/skills", { name: "Code review", template: "Review this {{language}} code:\n{{code}}" })).json(),
    ).skill;
    expect(a.variables).toEqual(["language", "code"]);
    const b = SkillResponseSchema.parse((await call("POST", "/v1/skills", { name: "Summarise", template: "Summarise: {{text}}" })).json()).skill;

    const used = SkillResponseSchema.parse((await call("PATCH", `/v1/skills/${b.id}`, { used: true })).json()).skill;
    expect(used.useCount).toBe(1);
    expect(used.updatedAt).toBe(b.updatedAt);
    const list = SkillListResponseSchema.parse((await call("GET", "/v1/skills")).json()).skills;
    expect(list.map((s) => s.id)).toEqual([b.id, a.id]);

    const edited = SkillResponseSchema.parse((await call("PATCH", `/v1/skills/${a.id}`, { template: "Review {{code}}" })).json()).skill;
    expect(edited.variables).toEqual(["code"]);
    expect((await call("DELETE", `/v1/skills/${a.id}`)).statusCode).toBe(204);
    expect((await call("PATCH", `/v1/skills/${a.id}`, { used: true })).statusCode).toBe(404);
  });

  it("validates input and keeps skills private", async () => {
    expect((await call("POST", "/v1/skills", { name: "x", template: "" })).statusCode).toBe(400);
    expect((await call("POST", "/v1/skills", { name: "", template: "x" })).statusCode).toBe(400);
    const mine = SkillResponseSchema.parse((await call("POST", "/v1/skills", { name: "Mine", template: "x" })).json()).skill;
    expect((await call("PATCH", `/v1/skills/${mine.id}`, { name: "Stolen" }, other)).statusCode).toBe(404);
    expect((await call("DELETE", `/v1/skills/${mine.id}`, undefined, other)).statusCode).toBe(404);
    expect(SkillListResponseSchema.parse((await call("GET", "/v1/skills", undefined, other)).json()).skills).toEqual([]);
  });
});
