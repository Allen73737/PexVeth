import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Native from "./native";

const disk = new Map<string, { content: string; modifiedMs: number }>();
const writes: string[] = [];
vi.mock("./native", async (orig) => {
  const real = await orig<typeof Native>();
  return {
    ...real,
    readFile: vi.fn(async (_root: string, path: string) => {
      const f = disk.get(path);
      if (!f) throw { code: "not_found", message: `not found: ${path}` };
      return { content: f.content, binary: false, size: f.content.length, modifiedMs: f.modifiedMs };
    }),
    writeFile: vi.fn(async (_root: string, path: string, content: string, expected: number | null) => {
      if (path === "locked.ts") throw { code: "conflict", message: "locked.ts changed on disk" };
      const f = disk.get(path);
      if (f && expected !== f.modifiedMs) throw { code: "conflict", message: "changed on disk" };
      writes.push(path);
      const modifiedMs = (f?.modifiedMs ?? 0) + 1;
      disk.set(path, { content, modifiedMs });
      return modifiedMs;
    }),
    trashEntry: vi.fn(async (_root: string, path: string) => {
      disk.delete(path);
    }),
  };
});

vi.mock("../chat/ModelPicker", () => ({ ModelPicker: () => null }));
const { Assistant, ChangeSet } = await import("./Assistant");
const { buildContext } = await import("./context");
const { parseReply } = await import("./proposals");
const { useAssistant } = await import("./assistant-store");
const { useStudio } = await import("./store");
const { useSession } = await import("../../stores/session");

const tab = (path: string, content: string, over: Partial<{ status: string; binary: boolean }> = {}) => ({ path, content, status: "ready", binary: false, ...over });

describe("assistant context", () => {
  it("sends the active file first, then other open files, within the budget", () => {
    const limits = { active: 100, other: 40, total: 150 };
    const r = buildContext(
      "app",
      [tab("b.ts", "b".repeat(30)), tab("a.ts", "a".repeat(120)), tab("c.ts", "c".repeat(60)), tab("img.png", "", { binary: true }), tab("d.ts", "d")],
      "a.ts",
      "sel",
      limits,
    );
    expect(r.included).toEqual(["a.ts", "b.ts", "d.ts"]);
    expect(r.omitted).toEqual(["c.ts"]);
    expect(r.text.indexOf("Active file: a.ts")).toBeLessThan(r.text.indexOf("Open file: b.ts"));
    expect(r.text).toContain("… (truncated)");
    expect(r.text).toContain("Also open (contents not included): c.ts, img.png");
    expect(r.text).not.toContain("c".repeat(60));
    expect(r.text).toContain("Selected text:");
  });

  it("never sends files that hold secrets, even open ones", () => {
    const r = buildContext("app", [tab(".env", "KEY=hunter2"), tab("a.ts", "a")], ".env", "");
    expect(r.included).toEqual(["a.ts"]);
    expect(r.text).not.toContain("hunter2");
  });

  it("always includes the active file even when it alone fills the budget", () => {
    const r = buildContext("app", [tab("big.ts", "x".repeat(500))], "big.ts", "", { active: 1000, other: 10, total: 100 });
    expect(r.included).toEqual(["big.ts"]);
  });
});

const fence = "```";
const reply = [
  "Two changes.",
  `${fence}pexveth-file path=src/a.ts`,
  "export const a = 2;",
  fence,
  `${fence}pexveth-file path=src/new.ts`,
  "export const n = 1;",
  fence,
  `${fence}pexveth-file path=locked.ts`,
  "x",
  fence,
].join("\n");

beforeEach(() => {
  disk.clear();
  writes.length = 0;
  disk.set("src/a.ts", { content: "export const a = 1;\n", modifiedMs: 10 });
  disk.set("locked.ts", { content: "old\n", modifiedMs: 5 });
  useStudio.setState({ root: { path: "C:/app", name: "app", trusted: true }, tabs: [] });
  useAssistant.setState({ decisions: {}, activity: [] });
});

describe("change sets", () => {
  it("applies in order, stops at the first failure, then undoes newest first", async () => {
    render(<ChangeSet messageId="m1" parts={parseReply(reply)} />);
    expect(screen.getByRole("group", { name: "Change set: 3 file changes" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Apply all (3)" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Undo all (2)" })).toBeTruthy());
    expect(screen.getByText("1 to review")).toBeTruthy();
    expect(writes).toEqual(["src/a.ts", "src/new.ts"]);
    expect(disk.get("locked.ts")?.content).toBe("old\n");
    // The failed one is still pending, so it can be retried.
    expect(screen.getByRole("button", { name: "Apply all (1)" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Undo all (2)" }));
    await waitFor(() => expect(disk.get("src/a.ts")?.content).toBe("export const a = 1;\n"));
    expect(disk.has("src/new.ts")).toBe(false);
    expect(useAssistant.getState().activity.map((a) => [a.target, a.status])).toEqual([
      ["src/new.ts", "undone"],
      ["src/a.ts", "undone"],
    ]);
  });

  it("discards every pending change at once and hides for single-file replies", async () => {
    const { container } = render(<ChangeSet messageId="m2" parts={parseReply(reply)} />);
    fireEvent.click(screen.getByRole("button", { name: "Discard all" }));
    await act(async () => {});
    expect(Object.values(useAssistant.getState().decisions)).toEqual([{ state: "discarded" }, { state: "discarded" }, { state: "discarded" }]);
    expect(writes).toEqual([]);
    expect(screen.getByText("Reviewed")).toBeTruthy();

    container.remove();
    const single = render(<ChangeSet messageId="m3" parts={parseReply(`${fence}pexveth-file path=a.ts\nx\n${fence}`)} />);
    expect(single.container.innerHTML).toBe("");
  });
});

it("survives browser engines whose scrollIntoView answers with a promise", () => {
  Element.prototype.scrollIntoView = () => Promise.resolve() as never;
  useSession.setState({ status: "signed_in" } as never);
  const view = render(<Assistant selection="" />);
  act(() => useAssistant.getState().push({ id: "m", role: "user", content: "Hi" }));
  view.unmount();
});
