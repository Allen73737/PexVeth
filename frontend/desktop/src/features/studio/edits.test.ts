import { expect, it, vi } from "vitest";
import type * as Native from "./native";
import { applyHunks, parseHunks, withLineEndings } from "./edits";
import { parseReply } from "./proposals";

const disk: Record<string, string> = {};
vi.mock("./native", async (orig) => ({
  ...(await orig<typeof Native>()),
  indexFiles: vi.fn(async () => Object.keys(disk)),
  readFile: vi.fn(async (_r: string, path: string) => {
    if (!(path in disk)) throw { code: "not_found" };
    return { content: disk[path], binary: false, size: 1, modifiedMs: 1 };
  }),
}));
const { outline, projectContext } = await import("./project-context");

const F = "```";
const block = (...hunks: [string, string][]) => hunks.map(([a, b]) => `<<<<<<< FIND\n${a}=======\n${b}>>>>>>> END\n`).join("");

it("reads an edit from a reply, with code that has fences and empty parts", () => {
  const [text, p, after] = parseReply(`Do it.\n${F}${"`"}pexveth-edit path=README.md\n${block(["a\n", `${F}js\nb\n${F}\n`], ["gone\n", ""])}${F}${"`"}\nDone.`);
  expect(text).toEqual({ kind: "text", text: "Do it.\n" });
  expect(p).toEqual({ kind: "proposal", complete: true, proposal: { kind: "edit", path: "README.md", hunks: [{ find: "a\n", replace: `${F}js\nb\n${F}\n` }, { find: "gone\n", replace: "" }] } });
  expect(after).toEqual({ kind: "text", text: "Done." });
  expect(parseReply(`${F}pexveth-edit path=a.ts\n<<<<<<< FIND\nx`)).toMatchObject([{ kind: "proposal", complete: false }]);
  expect(parseReply(`${F}pexveth-edit path=a.ts\njust code\n${F}`)).toMatchObject([{ kind: "text" }]);
  expect(parseReply(`${F}pexveth-edit path=../a.ts\n${block(["a\n", "b\n"])}${F}`)).toMatchObject([{ kind: "text" }]);
});

it("changes only the lines meant, and refuses to guess", () => {
  const file = "function a() {\n  return 1;  \n}\n\nfunction b() {\n  return 2;\n}";
  expect(applyHunks(file, parseHunks(block(["  return 1;\n", "  return 10;\n"], ["  return 2;\n}\n", "}\n"])))).toBe("function a() {\n  return 10;\n}\n\nfunction b() {\n}");
  expect(applyHunks(file, [{ find: "return 2", replace: "return 3" }])).toContain("  return 3;\n}");
  expect(applyHunks("a\r\nb\r\n", [{ find: "b\n", replace: "c\nd\n" }])).toBe("a\r\nc\r\nd\r\n");
  expect(applyHunks("", [{ find: "", replace: "new\n" }])).toBe("new\n");
  expect(() => applyHunks("x\nx\n", [{ find: "x\n", replace: "y\n" }])).toThrow("2 times");
  expect(() => applyHunks("x", [{ find: "nope\n", replace: "" }])).toThrow("isn't in the file");
  expect(() => applyHunks("x", [{ find: "x\n", replace: "y\n" }, { find: "x\n", replace: "" }])).toThrow("Part 2");
  expect(() => applyHunks("x", [{ find: "", replace: "y" }])).toThrow("empty");
  // "$&" and the like are plain text.
  expect(applyHunks("cost", [{ find: "cost\n", replace: "$& $1\n" }])).toBe("$& $1");
  expect([withLineEndings("a\r\n", "b\nc\r\n"), withLineEndings(null, "b\n")]).toEqual(["b\r\nc\r\n", "b\n"]);
});

it("knows the project's rules once each, its files, and not its secrets", async () => {
  Object.assign(disk, { "AGENTS.md": "Use tabs.", "CLAUDE.md": "Use tabs.\n", ".cursorrules": "No semicolons.", ".env": "KEY=1", "src/a.ts": "" });
  const p = await projectContext("C:/app");
  expect(p.rules).toEqual(["AGENTS.md", ".cursorrules"]);
  expect(p.text.match(/Use tabs/g)).toHaveLength(1);
  expect(p.text).toContain("src/a.ts");
  expect(p.text).not.toContain(".env");
  const big = outline([...Array.from({ length: 400 }, (_, i) => `src/deep/er/x/f${i}.ts`), "package.json"]);
  expect(big).toContain("src/deep/er/ (400 files)");
  expect(big).toContain("package.json");
});
