import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthResponse, Skill } from "@pexveth/api-contracts";
import { clearRefreshToken } from "../../services/credentials";
import { __resetSessionForTests, sessionActions } from "../../stores/session";
import ExtensionsWorkspace from "./index";
import { exportSkills, parseSkillFile, planImport, SKILL_FILE_MAX_SKILLS, skillFileName } from "./transfer";

const skill = (name: string, template: string, over: Partial<Skill> = {}): Skill => ({
  id: `skl_${name.replace(/\W/g, "")}`,
  name,
  description: "",
  template,
  variables: [],
  useCount: 3,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  ...over,
});

describe("skill files", () => {
  it("round-trips only the portable fields", () => {
    const text = exportSkills([skill("Review", "Review {{code}}", { description: "d" })], new Date("2026-12-05T10:00:00Z"));
    expect(text).not.toContain("skl_");
    expect(text).not.toContain("useCount");
    expect(parseSkillFile(text)).toEqual({ ok: true, skills: [{ name: "Review", description: "d", template: "Review {{code}}" }], invalid: 0 });
    expect(skillFileName(4, new Date("2026-12-05T10:00:00Z"))).toBe("pexveth-skills-4-2026-12-05.json");
  });

  it("rejects files that aren't skill files and counts invalid entries", () => {
    expect(parseSkillFile("{nope").ok).toBe(false);
    expect(parseSkillFile(JSON.stringify({ skills: [] })).ok).toBe(false);
    expect(parseSkillFile(JSON.stringify({ format: "pexveth.skills", version: 99, skills: [] }))).toMatchObject({ ok: false, error: expect.stringContaining("newer version") });
    const many = Array.from({ length: SKILL_FILE_MAX_SKILLS + 1 }, () => ({ name: "a", template: "b" }));
    expect(parseSkillFile(JSON.stringify({ format: "pexveth.skills", version: 1, skills: many })).ok).toBe(false);
    const mixed = parseSkillFile(
      JSON.stringify({ format: "pexveth.skills", version: 1, skills: [{ name: "ok", template: "t" }, { name: "", template: "t" }, { name: "x", template: "y".repeat(9000) }, 5] }),
    );
    expect(mixed).toEqual({ ok: true, skills: [{ name: "ok", description: "", template: "t" }], invalid: 3 });
  });

  it("never overwrites: skips exact copies and renames clashes", () => {
    const steps = planImport(
      [
        { name: "Review", description: "", template: "same" },
        { name: "review", description: "", template: "different" },
        { name: "Review", description: "", template: "another" },
        { name: "New one", description: "", template: "t" },
      ],
      [skill("Review", "same")],
    );
    expect(steps.map((s) => [s.kind, s.skill.name])).toEqual([
      ["skip", "Review"],
      ["rename", "review (imported)"],
      ["rename", "Review (imported 2)"],
      ["add", "New one"],
    ]);
    const long = planImport([{ name: "x".repeat(60), description: "", template: "b" }], [skill("x".repeat(60), "a")]);
    expect(long[0]!.skill.name.length).toBeLessThanOrEqual(60);
    expect(long[0]!.skill.name.endsWith(" (imported)")).toBe(true);
  });
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const auth: AuthResponse = {
  user: { id: "usr_1", email: "a@b.co", displayName: null, createdAt: "2026-11-01T00:00:00.000Z" },
  tokens: {
    accessToken: "pva.t",
    accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    refreshToken: "pvr_aaaaaaaaaaaaaaaaaaaa",
    refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    sessionId: "ses_1",
  },
};

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  __resetSessionForTests();
  await clearRefreshToken();
});
afterEach(() => vi.unstubAllGlobals());

describe("skill library import and export", () => {
  it("previews an import, then creates only new skills", async () => {
    fetchMock.mockResolvedValueOnce(json(200, auth));
    await sessionActions.signIn("a@b.co", "pw");
    let library = [skill("Review", "same")];
    const created: unknown[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/skills") && init?.method === "POST") {
        const body = JSON.parse(init.body as string);
        created.push(body);
        const s = skill(body.name, body.template);
        library = [...library, s];
        return json(201, { skill: s });
      }
      if (url.endsWith("/v1/skills")) return json(200, { skills: library });
      throw new Error(`unexpected ${url}`);
    });
    const { container } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ExtensionsWorkspace />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Review" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Export" })).toBeTruthy();

    const file = new File(
      [exportSkills([skill("Review", "same"), skill("Review", "changed"), skill("Tests", "Write tests for {{code}}")])],
      "shared.json",
      { type: "application/json" },
    );
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
    const dialog = await screen.findByRole("dialog", { name: "Import skills" });
    const rows = within(dialog).getAllByRole("listitem").map((li) => li.textContent);
    expect(rows).toEqual(["ReviewAlready in library", "Review (imported)Renamed from “Review”", "TestsNew"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Import 2 skills" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Import skills" })).toBeNull());
    expect(created).toEqual([
      { name: "Review (imported)", description: "", template: "changed" },
      { name: "Tests", description: "", template: "Write tests for {{code}}" },
    ]);
    expect(await screen.findByRole("heading", { name: "Tests" })).toBeTruthy();
  });

  it("explains files it can't read without creating anything", async () => {
    fetchMock.mockResolvedValueOnce(json(200, auth));
    await sessionActions.signIn("a@b.co", "pw");
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") throw new Error("should not create");
      if (url.endsWith("/v1/skills")) return json(200, { skills: [] });
      throw new Error(`unexpected ${url}`);
    });
    const { container } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ExtensionsWorkspace />
      </QueryClientProvider>,
    );
    await screen.findByText("Your skill library is empty");
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(["{}"], "x.json")] } });
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1));
    expect(screen.queryByRole("dialog", { name: "Import skills" })).toBeNull();
  });
});
