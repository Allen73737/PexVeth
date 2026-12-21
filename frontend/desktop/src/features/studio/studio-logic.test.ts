import { describe, expect, it } from "vitest";
import { diffLines, diffStats, withContext } from "./diff";
import { parseReply, safeRelativePath } from "./proposals";

describe("diffLines", () => {
  it("marks added, removed and unchanged lines with line numbers", () => {
    const d = diffLines("a\nb\nc", "a\nB\nc\nd");
    expect(d.map((l) => `${l.kind}:${l.text}`)).toEqual(["same:a", "del:b", "add:B", "same:c", "add:d"]);
    expect(d[2]).toMatchObject({ newLine: 2 });
    expect(diffStats(d)).toEqual({ added: 2, removed: 1 });
  });

  it("handles new and emptied files", () => {
    expect(diffStats(diffLines("", "x\ny"))).toEqual({ added: 2, removed: 0 });
    expect(diffStats(diffLines("x", ""))).toEqual({ added: 0, removed: 1 });
    expect(diffLines("same", "same").every((l) => l.kind === "same")).toBe(true);
  });

  it("collapses unchanged regions into separators", () => {
    const old = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
    const next = old.replace("line 20", "LINE 20");
    const ctx = withContext(diffLines(old, next), 2);
    expect(ctx[0]).toBeNull();
    expect(ctx.filter(Boolean)).toHaveLength(6);
  });
});

describe("assistant proposals", () => {
  it("extracts file and run proposals between prose", () => {
    const reply = [
      "Fix the typo:",
      "```pexveth-file path=src/app.ts",
      "export const x = 1;",
      "```",
      "Then run the tests:",
      "```pexveth-run",
      "pnpm test",
      "```",
      "Done.",
    ].join("\n");
    const parts = parseReply(reply);
    expect(parts.map((p) => p.kind)).toEqual(["text", "proposal", "text", "proposal", "text"]);
    expect(parts[1]).toEqual({ kind: "proposal", complete: true, proposal: { kind: "file", path: "src/app.ts", content: "export const x = 1;\n" } });
    expect(parts[3]).toMatchObject({ proposal: { kind: "run", command: "pnpm test" } });
  });

  it("marks a block still streaming as incomplete", () => {
    const parts = parseReply("Here:\n```pexveth-file path=a.txt\nhalf");
    expect(parts.at(-1)).toMatchObject({ kind: "proposal", complete: false });
  });

  it("refuses paths outside the workspace and multi-line commands", () => {
    for (const bad of ["../x", "/etc/passwd", "C:\\Windows\\x", "a//b", ""]) expect(safeRelativePath(bad)).toBeNull();
    expect(safeRelativePath("./src\\main.rs")).toBe("src/main.rs");
    const parts = parseReply("```pexveth-file path=../../evil\nx\n```\n```pexveth-run\nrm -rf a\nrm -rf b\n```\n");
    expect(parts.some((p) => p.kind === "proposal")).toBe(false);
  });

  it("leaves ordinary code blocks as prose", () => {
    expect(parseReply("```ts\nconst a = 1;\n```")).toEqual([{ kind: "text", text: "```ts\nconst a = 1;\n```" }]);
  });

  it("extracts autopilot workspace read, search, and list blocks", () => {
    const reply = [
      "Let me check:",
      "```pexveth-list dir=src",
      "```",
      "```pexveth-read path=src/index.ts",
      "```",
      "```pexveth-search query=handleSubmit",
      "```",
    ].join("\n");
    const parts = parseReply(reply);
    expect(parts.filter((p) => p.kind === "proposal").map((p) => (p.kind === "proposal" ? p.proposal : null))).toEqual([
      { kind: "list", dir: "src" },
      { kind: "read", path: "src/index.ts" },
      { kind: "search", query: "handleSubmit" },
    ]);
  });
});
