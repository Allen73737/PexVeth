import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Native from "./native";

const files: Record<string, string> = {
  "package.json": JSON.stringify({ scripts: { test: "vitest run" } }),
  "pnpm-lock.yaml": "",
  "src/add.ts": "export const add = (a: number, b: number) => a - b;\n",
};
const writes: { path: string; content: string }[] = [];
vi.mock("./native", async (orig) => {
  const real = await orig<typeof Native>();
  return {
    ...real,
    listDir: vi.fn(async () => Object.keys(files).filter((p) => !p.includes("/")).map((name) => ({ name, path: name, kind: "file", size: 1 }))),
    readFile: vi.fn(async (_root: string, path: string) => {
      if (!(path in files)) throw { code: "not_found", message: "missing" };
      return { content: files[path]!, binary: false, size: files[path]!.length, modifiedMs: 1 };
    }),
    gitDiff: vi.fn(async (_root: string, path: string) => `--- a/${path}\n+++ b/${path}\n-old\n+${files[path] ?? ""}`),
    writeFile: vi.fn(async (_root: string, path: string, content: string) => {
      writes.push({ path, content });
      files[path] = content;
      return 2;
    }),
  };
});

const { sessionActions } = await import("../../stores/session");
const { useStudio } = await import("./store");
const { ReviewLoop } = await import("./ReviewLoop");
const { detectTestCommand, parseReview, collectDiff } = await import("./review");

/** A model that answers each request in turn with the next scripted reply, as a chat stream. */
function model(replies: string[]) {
  const sent: { system: string; user: string }[] = [];
  vi.spyOn(sessionActions, "fetchStream").mockImplementation((async (_path: string, body: { messages: { content: string }[] }) => {
    sent.push({ system: body.messages[0]!.content, user: body.messages[1]!.content });
    const text = replies.shift() ?? "";
    const sse = `data: ${JSON.stringify({ type: "route", model: "groq:x", provider: "groq", displayName: "X", attempt: 1, reason: "selected" })}\n\ndata: ${JSON.stringify({ type: "delta", text })}\n\ndata: ${JSON.stringify({ type: "done" })}\n\n`;
    return new Response(sse);
  }) as never);
  return sent;
}

beforeEach(() => {
  writes.length = 0;
  localStorage.clear();
  vi.restoreAllMocks();
  useStudio.setState({ root: { path: "C:/repo", name: "repo", trusted: true }, runs: [] });
});

describe("review helpers", () => {
  it("finds the test command, reads findings, and keeps prose when the answer isn't JSON", async () => {
    expect(await detectTestCommand("C:/repo")).toBe("pnpm test");
    const r = parseReview('Here you go:\n```json\n{"summary":"One bug","findings":[{"severity":"low","title":"Typo"},{"severity":"high","file":"src/add.ts","line":1,"title":"Subtracts","detail":"Use +"}]}\n```');
    expect(r.findings.map((f) => f.severity)).toEqual(["high", "low"]);
    expect(r.findings[0]).toMatchObject({ file: "src/add.ts", line: 1, title: "Subtracts" });
    expect(parseReview("Looks fine to me.")).toEqual({ summary: "Looks fine to me.", findings: [] });
    const d = await collectDiff("C:/repo", [{ path: "src/add.ts", code: " M" }, { path: "new.txt", code: "??" }]);
    expect(d.files).toEqual(["src/add.ts", "new.txt"]);
    expect(d.text).toContain("+++ b/src/add.ts");
  });
});

describe("review and fix", () => {
  it("reviews, runs tests, applies a fix only on a click, and writes the commit message", async () => {
    const sent = model([
      JSON.stringify({ summary: "add() is wrong.", findings: [{ severity: "high", file: "src/add.ts", line: 1, title: "Subtracts instead of adds", detail: "Use a + b." }] }),
      "Changed - to +.\n```pexveth-file path=src/add.ts\nexport const add = (a: number, b: number) => a + b;\n```\n```pexveth-file path=../outside.ts\nbad\n```",
      "Fix add() to add\n\nIt subtracted.",
    ]);
    const run = vi.spyOn(useStudio.getState(), "run").mockImplementation(async (command: string) => {
      useStudio.setState({ runs: [{ id: 7, command, origin: "user", output: "FAIL add.test.ts\nexpected 3, got -1", exitCode: 1, running: false, startedAt: 0, dir: "", acceptsInput: false }] });
      return 7;
    });
    useStudio.setState({ run } as never);
    const onMessage = vi.fn();
    render(<ReviewLoop root="C:/repo" changes={[{ path: "src/add.ts", code: " M" }]} onMessage={onMessage} />);
    fireEvent.click(screen.getByRole("button", { name: /Review and fix/ }));

    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    const review = await screen.findByLabelText("Review");
    expect(within(review).getByText("Subtracts instead of adds")).toBeTruthy();
    expect(sent[0]!.user).toContain("+++ b/src/add.ts");

    await waitFor(() => expect((screen.getByLabelText("Test command") as HTMLInputElement).value).toBe("pnpm test"));
    fireEvent.click(screen.getByRole("button", { name: "Run tests" }));
    expect(await screen.findByText(/failed \(exit 1\)/)).toBeTruthy();
    expect(run).toHaveBeenCalledWith("pnpm test", "user");
    expect(localStorage.getItem("pexveth.studio.testCommand:C:/repo")).toBe("pnpm test");

    fireEvent.click(screen.getByRole("button", { name: "Propose a fix" }));
    const fix = await screen.findByRole("group", { name: "Proposed fix" });
    // The failing output and the file went to the model; the file outside the folder was dropped.
    expect(sent[1]!.user).toContain("expected 3, got -1");
    expect(sent[1]!.user).toContain("a - b");
    expect(within(fix).getAllByRole("listitem")).toHaveLength(1);
    expect(writes).toEqual([]);
    fireEvent.click(within(fix).getByRole("button", { name: "Apply the change" }));
    await waitFor(() => expect(writes).toEqual([{ path: "src/add.ts", content: "export const add = (a: number, b: number) => a + b;\n" }]));
    expect(screen.getByRole("button", { name: "Run again" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Write commit message" }));
    await waitFor(() => expect(onMessage).toHaveBeenCalledWith("Fix add() to add\n\nIt subtracted."));
  });
});
