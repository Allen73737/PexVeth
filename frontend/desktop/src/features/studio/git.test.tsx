import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Native from "./native";
import type { GitStatus } from "./native";

let status: GitStatus;
const calls: unknown[][] = [];
vi.mock("./native", async (orig) => {
  const real = await orig<typeof Native>();
  return {
    ...real,
    gitStatus: vi.fn(async () => status),
    gitDiff: vi.fn(async () => ""),
    gitStage: vi.fn(async (_root: string, paths: string[]) => {
      calls.push(["stage", paths]);
      status = { ...status, changes: status.changes.map((c) => (paths.includes(c.path) ? { ...c, code: c.code === "??" ? "A " : `${c.code[1]} ` } : c)) };
    }),
    gitUnstage: vi.fn(async (_root: string, paths: string[]) => {
      calls.push(["unstage", paths]);
      status = { ...status, changes: status.changes.map((c) => (paths.includes(c.path) ? { ...c, code: c.code === "A " ? "??" : ` ${c.code[0]}` } : c)) };
    }),
    gitCommit: vi.fn(async (_root: string, message: string, stageAll: boolean) => {
      calls.push(["commit", message, stageAll]);
      return "";
    }),
    gitRemote: vi.fn(async () => ({ name: null, url: null, upstream: null, ahead: 0, behind: 0 })),
    gitBranches: vi.fn(async () => [
      { name: "main", current: true },
      { name: "feature/x", current: false },
    ]),
    gitLog: vi.fn(async (_root: string, skip: number, path: string | null) => {
      calls.push(["log", skip, path]);
      const n = path ? 1 : skip ? 2 : real.GIT_LOG_PAGE;
      return Array.from({ length: n }, (_, i) => ({ hash: String(skip + i).padStart(40, "a"), author: "Ada", date: "2026-12-01T10:00:00+05:30", subject: `Commit ${skip + i}`, refs: "" }));
    }),
    gitShow: vi.fn(async (_root: string, hash: string) => `Body of ${hash.slice(-2)}\n+added line`),
    gitSwitch: vi.fn(async (_root: string, name: string, create: boolean) => {
      calls.push(["switch", name, create]);
      if (name === "dirty") throw { code: "git", message: "Your local changes would be overwritten by checkout" };
      status = { ...status, branch: name };
    }),
  };
});

const { GitPanel, splitChanges } = await import("./GitPanel");
const { useStudio } = await import("./store");
const { useNotifications } = await import("../../stores/notifications");

beforeEach(() => {
  calls.length = 0;
  status = {
    repository: true,
    branch: "main",
    changes: [
      { path: "src/a.ts", code: " M" },
      { path: "notes.md", code: "??" },
    ],
  };
  useStudio.setState({ root: { path: "C:/repo", name: "repo", trusted: true } });
});

const renderPanel = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <GitPanel />
    </QueryClientProvider>,
  );

describe("splitChanges", () => {
  it("puts index changes in Staged and work-tree changes in Changes", () => {
    const s = splitChanges([
      { path: "both", code: "MM" },
      { path: "new", code: "??" },
      { path: "added", code: "A " },
      { path: "gone", code: " D" },
    ]);
    expect(s.staged.map((c) => [c.path, c.code])).toEqual([
      ["both", "M "],
      ["added", "A "],
    ]);
    expect(s.unstaged.map((c) => [c.path, c.code])).toEqual([
      ["both", " M"],
      ["new", "??"],
      ["gone", " D"],
    ]);
  });
});

describe("Git panel", () => {
  it("stages single files, commits only what is staged, and unstages", async () => {
    renderPanel();
    expect(await screen.findByRole("button", { name: "Commit all (2)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stage src/a.ts" }));
    const staged = await screen.findByRole("region", { name: "Staged (1)" });
    expect(within(staged).getByText("src/a.ts")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Changes (1)" })).getByText("notes.md")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Commit message"), { target: { value: "Fix a" } });
    fireEvent.click(screen.getByRole("button", { name: "Commit staged (1)" }));
    await waitFor(() => expect(calls).toContainEqual(["commit", "Fix a", false]));

    fireEvent.click(screen.getByRole("button", { name: "Unstage src/a.ts" }));
    expect(await screen.findByRole("button", { name: "Commit all (2)" })).toBeTruthy();
    expect(calls.slice(0, 1)).toEqual([["stage", ["src/a.ts"]]]);
    expect(calls).toContainEqual(["unstage", ["src/a.ts"]]);
  });

  it("stages everything in a group at once", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Stage all" }));
    expect(await screen.findByRole("region", { name: "Staged (2)" })).toBeTruthy();
    expect(calls[0]).toEqual(["stage", ["src/a.ts", "notes.md"]]);
  });

  it("switches and creates branches, and reports Git's refusal as-is", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: /Switch branch/ }));
    const list = await screen.findByRole("list", { name: "Branches" });
    expect(within(list).getByRole("button", { name: /main/ }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(within(list).getByRole("button", { name: "feature/x" }));
    await waitFor(() => expect(calls).toContainEqual(["switch", "feature/x", false]));
    expect(await screen.findByText("feature/x", { selector: ".git__branch-name" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Switch branch/ }));
    fireEvent.change(await screen.findByLabelText("New branch name"), { target: { value: "dirty" } });
    fireEvent.click(screen.getByRole("button", { name: "Create branch and switch to it" }));
    await waitFor(() => expect(calls).toContainEqual(["switch", "dirty", true]));
    await waitFor(() =>
      expect(useNotifications.getState().items.some((n) => n.description === "Your local changes would be overwritten by checkout")).toBe(true),
    );
  });
});

describe("history", () => {
  it("loads older commits, shows one commit's changes, and can follow the open file", async () => {
    useStudio.setState({ activePath: "src/a.ts" });
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "History" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Commit 3 / }));
    expect(await screen.findByText(/Body of a3/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Older commits" }));
    expect(await screen.findByRole("button", { name: /^Commit 51 / })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Older commits" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Only a.ts" }));
    await waitFor(() => expect(calls.filter(([c]) => c === "log")).toEqual([["log", 0, null], ["log", 50, null], ["log", 0, "src/a.ts"]]));
    useStudio.setState({ activePath: null });
  });
});
