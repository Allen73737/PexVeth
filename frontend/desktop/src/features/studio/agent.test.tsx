import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type * as Native from "./native";
import type { ProcessExit, ProcessOutput } from "./native";
import type { SavedChat } from "./chats";
import type * as Session from "../../stores/session";

const disk = new Map<string, { content: string; modifiedMs: number }>();
let out: (e: ProcessOutput) => void;
let exit: (e: ProcessExit) => void;
let nextId = 1;
/** How each command ends. */
const commands: Record<string, () => [string, number]> = {};
const spawned: string[] = [];
const killed: number[] = [];
vi.mock("./native", async (orig) => ({
  ...(await orig<typeof Native>()),
  indexFiles: vi.fn(async () => [...disk.keys()]),
  readFile: vi.fn(async (_r: string, path: string) => {
    const f = disk.get(path);
    if (!f) throw { code: "not_found", message: `not found: ${path}` };
    return { content: f.content, binary: false, size: 1, modifiedMs: f.modifiedMs };
  }),
  writeFile: vi.fn(async (_r: string, path: string, content: string) => {
    disk.set(path, { content, modifiedMs: (disk.get(path)?.modifiedMs ?? 0) + 1 });
    return disk.get(path)!.modifiedMs;
  }),
  trashEntry: vi.fn(async (_r: string, path: string) => void disk.delete(path)),
  searchFiles: vi.fn(async () => [{ path: ".env", line: 1, text: "KEY=hunter2" }, { path: "a.ts", line: 1, text: "one" }]),
  onProcessEvents: vi.fn(async (o: typeof out, e: typeof exit) => {
    out = o;
    exit = e;
    return () => {};
  }),
  spawnProcess: vi.fn(async (_r: string, command: string) => {
    const id = nextId++;
    spawned.push(command);
    const how = commands[command];
    if (how) {
      // Ends before the app has said which number it got.
      const [text, code] = how();
      out({ id, stream: "stdout", data: text });
      exit({ id, code });
    }
    return id;
  }),
  killProcess: vi.fn(async (id: number) => void killed.push(id)),
  lspInstalled: vi.fn(async () => []),
  onLsp: vi.fn(async () => () => {}),
  lspStopAll: vi.fn(async () => {}),
}));

vi.mock("../chat/ModelPicker", () => ({ ModelPicker: () => null }));

const kept = new Map<string, SavedChat>();
vi.mock("./chats", () => ({
  listChats: vi.fn(async (root: string) => [...kept.values()].filter((c) => c.root === root)),
  saveChat: vi.fn(async (c: SavedChat) => void kept.set(c.id, structuredClone(c))),
  removeChat: vi.fn(async (id: string) => void kept.delete(id)),
}));

const replies: string[] = [];
const sent: { role: string; content: string }[][] = [];
vi.mock("../../stores/session", async (orig) => {
  const real = await orig<typeof Session>();
  return {
    ...real,
    sessionActions: {
      ...real.sessionActions,
      fetchStream: vi.fn(async (_p: string, body: { messages: { role: string; content: string }[] }) => {
        sent.push(body.messages);
        const text = replies.shift() ?? "Done.";
        return new Response(`data: ${JSON.stringify({ type: "delta", text })}\n\n`);
      }),
    },
  };
});

const { sendPrompt, shorten, stopTask, useAgent } = await import("./agent");
const { Assistant } = await import("./Assistant");
const { useAssistant } = await import("./assistant-store");
const { useSession } = await import("../../stores/session");
const { mentionAt, mentioned } = await import("./mentions");
const { isCheck, mayEdit } = await import("./permissions");
const { useStudio } = await import("./store");

const F = "```";
const edit = (path: string, a: string, b: string) => `${F}pexveth-edit path=${path}\n<<<<<<< FIND\n${a}\n=======\n${b}\n>>>>>>> END\n${F}\n`;
const run = (c: string) => `${F}pexveth-run\n${c}\n${F}\n`;
const heard = (i: number) => sent[i]!.at(-1)!.content;

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
  disk.clear();
  kept.clear();
  disk.set("a.ts", { content: "one\ntwo\n", modifiedMs: 1 });
  for (const list of [replies, sent, spawned, killed]) list.length = 0;
  for (const k of Object.keys(commands)) delete commands[k];
  useStudio.setState({ root: null });
  useStudio.getState().openRoot({ path: "C:/app", name: "app", trusted: true } as never);
  useAssistant.setState({ messages: [], decisions: {}, activity: [], mode: "agent", autopilot: true });
  useSession.setState({ status: "signed_in" } as never);
});

it("looks, changes, tests, fixes what fails and ends, then undoes it all at once", async () => {
  useAssistant.setState({ level: "auto" });
  let tries = 0;
  commands["pnpm test"] = () => (tries++ ? ["\u001b[32mok\u001b[0m", 0] : ["expected 3", 1]);
  replies.push(
    `${F}pexveth-plan\n- [ ] change it\n- [ ] test it\n${F}\n${F}pexveth-read path=a.ts lines=2-2\n${F}\n${F}pexveth-read path=.env\n${F}\n${F}pexveth-search query=x\n${F}`,
    `${edit("a.ts", "two", "2")}${edit("a.ts", "nope", "x")}${run("pnpm test")}`,
    `${edit("a.ts", "2", "3")}${run("pnpm test")}`,
    `${F}pexveth-plan\n- [x] change it\n- [x] test it\n${F}\nAll done.`,
  );
  render(<Assistant selection="" />);
  await act(() => sendPrompt("Make it three"));
  expect(sent).toHaveLength(4);
  expect(heard(1)).toContain("lines 2-2 of 3]\n````\ntwo\n");
  expect(JSON.stringify(sent)).not.toContain("hunter2");
  expect(heard(2)).toMatch(/Applied\.[\s\S]*Not applied: the text to find isn't[\s\S]*exit code 1[\s\S]*expected 3/);
  expect(heard(3)).toContain("exit code 0:\n````\nok\n");
  expect(disk.get("a.ts")!.content).toBe("one\n3\n");
  expect(screen.getByText("Plan · 2 of 2 done")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Undo the whole task" }));
  await waitFor(() => expect(disk.get("a.ts")!.content).toBe("one\ntwo\n"));
});

it("asks for each change and command by default, and hears what the user decides or says", async () => {
  commands["pnpm lint"] = () => ["fine", 0];
  replies.push(`${edit("a.ts", "one", "1")}${edit("a.ts", "two", "2")}`, run("pnpm lint"), run("del *"), run("pnpm lint"));
  render(<Assistant selection="" />);
  const task = sendPrompt("Go");
  await screen.findByText(/Review the change to a\.ts/);
  expect(disk.get("a.ts")!.content).toBe("one\ntwo\n");
  fireEvent.click((await screen.findAllByRole("button", { name: "Apply" }))[0]!);
  await waitFor(() => expect(disk.get("a.ts")!.content).toBe("1\ntwo\n"));
  fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
  fireEvent.click(await screen.findByRole("button", { name: "Run, and don't ask again" }));
  await screen.findByText(/Run or skip: del/);
  expect(heard(1)).toMatch(/The user applied it[\s\S]*turned it down/);
  expect(spawned).toEqual(["pnpm lint"]);
  fireEvent.change(screen.getByLabelText("Message the assistant"), { target: { value: "No, never delete" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await act(() => task);
  expect(sent[3]!.slice(-2).map((m) => m.content)).toEqual([expect.stringContaining("Not run yet"), "No, never delete"]);
  // The same command again went ahead by itself.
  expect(spawned).toEqual(["pnpm lint", "pnpm lint"]);
  act(() => useStudio.getState().openRoot({ path: "C:/other", name: "other", trusted: true } as never));
  expect(useAssistant.getState()).toMatchObject({ level: "ask", allowed: [] });
});

it("stops when told, ending its command, and when it repeats itself or fails", async () => {
  useAssistant.setState({ level: "auto" });
  replies.push(run("pnpm build"));
  const task = sendPrompt("Go");
  await waitFor(() => expect(useStudio.getState().runs.some((r) => r.running)).toBe(true));
  stopTask();
  await task;
  expect(killed).toHaveLength(1);
  expect(sent).toHaveLength(1);
  expect(useAgent.getState().working).toBe(false);

  replies.push(...Array<string>(5).fill(`${F}pexveth-list dir=nowhere\n${F}`));
  await sendPrompt("Again");
  expect(sent).toHaveLength(3);
  expect(useAgent.getState().note).toContain("repeating itself");
});

it("never changes anything in Ask mode, or without trust", async () => {
  useAssistant.setState({ level: "auto", mode: "ask" });
  replies.push(edit("a.ts", "one", "1") + run("pnpm test"));
  await sendPrompt("Explain");
  expect([disk.get("a.ts")!.content, spawned.length, sent.length]).toEqual(["one\ntwo\n", 0, 1]);

  useAssistant.setState({ mode: "agent" });
  useStudio.getState().setRootTrusted(false);
  replies.push(run("pnpm test"));
  const task = sendPrompt("Test");
  await waitFor(() => expect(useAgent.getState().waiting).toContain("pnpm test"));
  expect(spawned).toEqual([]);
  // Closing the folder ends the task.
  useStudio.getState().closeRoot();
  await task;
});

it("lets only plain checks and ordinary files through", () => {
  for (const c of ["pnpm test", "npm run lint", "pnpm test:unit src/a.test.ts", "cargo test --all", "go test ./...", "python -m pytest -q tests", "git diff HEAD~1".replace("~1", ""), "dotnet build"]) expect([c, isCheck(c)]).toEqual([c, true]);
  for (const c of ["pnpm test && del x", "pnpm test | more", "npm run deploy", "npm install x", "npx tsc", "git push", "git diff --output=a.ts", "git diff --no-index a b", "git log %USERNAME%", "pytest C:/other", "pytest ../other", "pnpm testing", "go test -exec evil", "pnpm build:deploy", 'pnpm test "x"', "pnpm test\ndel x", "powershell", ""]) expect([c, isCheck(c)]).toEqual([c, false]);
  for (const p of [".git/hooks/pre-commit", ".github/workflows/ci.yml", "x/.vscode/tasks.json", "package.json", "AGENTS.md", ".env"]) expect([p, mayEdit("auto", p)]).toEqual([p, false]);
  expect([mayEdit("edits", "src/a.ts"), mayEdit("ask", "src/a.ts")]).toEqual([true, false]);
});

it("reads files named with @, and keeps chats per folder", async () => {
  disk.set("src/my file.ts", { content: "spaced", modifiedMs: 1 });
  disk.set(".env", { content: "KEY=hunter2", modifiedMs: 1 });
  useAssistant.setState({ level: "auto" });
  commands["pnpm test"] = () => ["ok", 0];
  replies.push(run("pnpm test"));
  const view = render(<Assistant selection="" />);
  const box = screen.getByLabelText<HTMLTextAreaElement>("Message the assistant");
  await waitFor(() => {
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.change(box, { target: { value: "Explain @myf" } });
    screen.getByRole("option", { name: "src/my file.ts" });
  });
  fireEvent.keyDown(box, { key: "Enter" });
  expect(box.value).toBe('Explain @"src/my file.ts" ');
  fireEvent.change(box, { target: { value: `${box.value}and @a.ts, not @.env or me@a.ts` } });
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(sent).toHaveLength(2));
  await waitFor(() => expect(useAgent.getState().working).toBe(false));
  expect(heard(0)).toMatch(/spaced[\s\S]*one\ntwo/);
  expect(JSON.stringify(sent)).not.toContain("hunter2");

  fireEvent.click(screen.getByRole("button", { name: /New chat/ }));
  fireEvent.click(await screen.findByRole("button", { name: /^Explain @/ }));
  expect(useAssistant.getState().messages[0]!.content).toMatch(/^Explain @/);
  expect(Object.values(useAssistant.getState().decisions)).toMatchObject([{ state: "ran", runId: null }]);
  act(() => useStudio.getState().openRoot({ path: "C:/other", name: "other", trusted: true } as never));
  expect(useAssistant.getState().messages).toEqual([]);
  view.unmount();
  expect(mentioned("see @a.ts. and (@b.ts)", ["a.ts", "b.ts"])).toEqual(["a.ts"]);
  expect([mentionAt("a@b", 3), mentionAt("hi @src/a", 9)]).toEqual([null, { from: 3, query: "src/a" }]);
});

it("shortens old results first and keeps the latest whole", () => {
  const h = Array.from({ length: 8 }, (_, i) => ({ role: "user" as const, content: `${i}`.repeat(1000) }));
  const s = shorten(h, 7000);
  expect(s.map((m) => m.content.length === 1000)).toEqual([false, false, false, true, true, true, true, true]);
  expect(shorten(h, 99_999)).toEqual(h);
});
