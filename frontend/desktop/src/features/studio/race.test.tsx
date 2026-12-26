import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import type * as Native from "./native";
import type * as Review from "./review";
import type { GitRemote, ProcessExit, ProcessOutput, Worktree } from "./native";

const calls: unknown[][] = [];
let remote: GitRemote;
let trees: Worktree[] = [];
let exits: number[] = [];
let onOut: (e: ProcessOutput) => void;
let onEnd: (e: ProcessExit) => void;
const disk = new Map<string, string>();
vi.mock("./native", async (orig) => ({
  ...(await orig<typeof Native>()),
  gitRemote: vi.fn(async () => remote),
  gitFetch: vi.fn(async () => void calls.push(["fetch"])),
  gitPull: vi.fn(async (_r: string, merge: boolean) => void calls.push(["pull", merge])),
  gitPush: vi.fn(async () => {
    calls.push(["push"]);
    throw { code: "git", message: "rejected by the server" };
  }),
  addWorktree: vi.fn(async (_r: string, name: string) => {
    const path = `C:/shop.worktrees/${name}`;
    trees = [...trees, { path, name, branch: `agent/${name}`, files: 0 }];
    return { path, name, trusted: true };
  }),
  listWorktrees: vi.fn(async () => trees),
  diffWorktree: vi.fn(async () => "+new line"),
  mergeWorktree: vi.fn(async (...a: unknown[]) => void calls.push(["merge", ...a])),
  removeWorktree: vi.fn(async (_r: string, path: string) => {
    calls.push(["remove", path]);
    trees = trees.filter((t) => t.path !== path);
  }),
  indexFiles: vi.fn(async () => ["src/a.ts", "src/secret.ts", "README.md"]),
  listDir: vi.fn(async () => []),
  readFile: vi.fn(async (_root: string, path: string) => ({ content: disk.get(path) ?? "old", binary: false, size: 3, modifiedMs: 1 })),
  writeFile: vi.fn(async (root: string, path: string, content: string) => {
    calls.push(["write", root, path]);
    disk.set(path, content);
    trees = trees.map((t) => (t.path === root ? { ...t, files: 1 } : t));
    return 1;
  }),
  onProcessEvents: vi.fn(async (o: typeof onOut, e: typeof onEnd) => {
    onOut = o;
    onEnd = e;
    return () => {};
  }),
  spawnProcess: vi.fn(async (root: string, command: string) => {
    calls.push(["spawn", root, command]);
    // Ends before the id is returned, as a quick command can.
    onOut({ id: 5, stream: "stdout", data: "1 test failed" });
    onEnd({ id: 5, code: exits.shift() ?? 0 });
    return 5;
  }),
}));
const asked: string[] = [];
const answers: string[] = [];
vi.mock("./review", async (orig) => ({
  ...(await orig<typeof Review>()),
  ask: vi.fn(async (_system: string, user: string) => {
    asked.push(user);
    return answers.shift() ?? "";
  }),
}));
vi.mock("../chat/api", async (orig) => ({
  ...(await orig<object>()),
  listModels: vi.fn(async () => [{ ref: "groq:fast", displayName: "Fast One", providerName: "Groq", locality: "cloud", freeTier: true }]),
}));
vi.mock("./terminals", async (orig) => ({ ...(await orig<object>()), listTools: vi.fn(async () => []) }));

const { RemoteBar } = await import("./RemoteBar");
const { RacePanel } = await import("./RacePanel");
const { parsePicked, useRace } = await import("./race");
const { useStudio } = await import("./store");
const { useNotifications } = await import("../../stores/notifications");
const show = (ui: React.ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

beforeEach(() => {
  calls.length = asked.length = answers.length = 0;
  trees = [];
  exits = [];
  disk.clear();
  useRace.setState({ runners: [] });
  useNotifications.setState({ items: [] });
  useStudio.setState({ root: { path: "C:/shop", name: "shop", trusted: true }, tabs: [] });
});

it("offers pull and push only when there is something to send or get", async () => {
  remote = { name: "origin", url: "https://host/a", upstream: "origin/main", ahead: 2, behind: 1 };
  const { unmount } = show(<RemoteBar root="C:/shop" branch="main" revision={0} />);
  expect(await screen.findByText("2 to push, 1 to pull")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Push" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Pull and merge" }));
  await waitFor(() => expect(calls).toContainEqual(["pull", true]));
  unmount();

  remote = { ...remote, upstream: null, ahead: 0, behind: 0 };
  show(<RemoteBar root="C:/shop" branch="new" revision={0} />);
  fireEvent.click(await screen.findByRole("button", { name: "Publish branch" }));
  await waitFor(() => expect(useNotifications.getState().items.map((n) => n.description)).toContain("rejected by the server"));
});

it("runs a model in its own copy, retries until tests pass, and merges or discards it", async () => {
  exits = [1, 0];
  answers.push(
    '["src/a.ts", "../../etc/passwd", "nope.ts"]',
    "Added it.\n```pexveth-file path=src/a.ts\nfirst\n```\n```pexveth-file path=src/secret.ts\nblind\n```\n",
    "Fixed.\n```pexveth-file path=src/a.ts\nsecond\n```\n",
  );
  show(<RacePanel />);
  fireEvent.change(await screen.findByLabelText("Task for the agents"), { target: { value: "Add a cart" } });
  await screen.findByRole("option", { name: /Fast One/ });
  fireEvent.change(screen.getByLabelText("Add a model"), { target: { value: "groq:fast" } });
  fireEvent.click(screen.getByLabelText("Test what the models write"));
  fireEvent.change(screen.getByLabelText("Test command"), { target: { value: "npm test" } });
  fireEvent.click(screen.getByRole("button", { name: "Start" }));

  const card = await screen.findByRole("listitem", { name: "Fast One" });
  await within(card).findByText(/tests passed/);
  const copy = trees[0]!.path;
  // Everything happened in the copy, and the file it was never shown was left alone.
  expect(calls.filter(([c]) => c === "write")).toEqual([["write", copy, "src/a.ts"], ["write", copy, "src/a.ts"]]);
  expect(calls.filter(([c]) => c === "spawn").every((c) => c[1] === copy)).toBe(true);
  expect(asked[2]).toContain("1 test failed");
  expect(asked[2]).toContain("first");
  expect(within(card).getByText("1 file changed", { exact: false })).toBeTruthy();

  fireEvent.click(within(card).getByRole("button", { name: "Changes" }));
  expect(await within(card).findByText(/new line/)).toBeTruthy();
  fireEvent.click(within(card).getByRole("button", { name: "Merge" }));
  await waitFor(() => expect(calls).toContainEqual(["merge", "C:/shop", copy, "Add a cart"]));
  await waitFor(() => expect(within(card).getByRole("button", { name: "Discard" })).toBeTruthy());
  fireEvent.click(within(card).getByRole("button", { name: "Discard" }));
  expect(calls.some(([c]) => c === "remove")).toBe(false);
  await waitFor(() => expect(within(card).getByRole("button", { name: "Delete this copy" }).hasAttribute("disabled")).toBe(false));
  fireEvent.click(within(card).getByRole("button", { name: "Delete this copy" }));
  await waitFor(() => expect(screen.queryByRole("listitem", { name: "Fast One" })).toBeNull());
});

it("reads the chosen files out of untidy answers", () => {
  const all = new Set(["a.ts", "b/c.ts"]);
  expect(parsePicked('Sure:\n```json\n["a.ts","./b/c.ts","x"]\n```', all)).toEqual(["a.ts", "b/c.ts"]);
  expect(parsePicked("- `a.ts`\n- /etc/hosts", all)).toEqual(["a.ts"]);
});
