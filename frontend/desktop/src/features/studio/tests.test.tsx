import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type * as Native from "./native";
import type { ProcessExit, ProcessOutput } from "./native";
import { CARGO, GO, PYTEST, VITEST } from "./test-outputs";

const disk: Record<string, string> = {};
const spawned: [string, string][] = [];
/** What each command prints. */
let prints: (command: string) => [string, number] = () => ["", 1];
vi.mock("./native", async (orig) => {
  const on: { out: (e: ProcessOutput) => void; exit: (e: ProcessExit) => void }[] = [];
  let id = 0;
  return {
    ...(await orig<typeof Native>()),
    indexFiles: vi.fn(async () => Object.keys(disk)),
    readFile: vi.fn(async (_r: string, path: string) => {
      if (!(path in disk)) throw { code: "not_found", message: "not found" };
      return { content: disk[path], binary: false, size: 1, modifiedMs: 1 };
    }),
    onProcessEvents: vi.fn(async (out: (e: ProcessOutput) => void, exit: (e: ProcessExit) => void) => {
      const me = { out, exit };
      on.push(me);
      return () => void on.splice(on.indexOf(me), 1);
    }),
    spawnProcess: vi.fn(async (_r: string, command: string, dir: string) => {
      spawned.push([dir, command]);
      const mine = ++id;
      setTimeout(() => {
        const [data, code] = prints(command);
        for (const l of [...on]) {
          l.out({ id: mine, stream: "stderr", data: "a warning\n" });
          l.out({ id: mine, stream: "stdout", data });
          l.exit({ id: mine, code });
        }
      });
      return mine;
    }),
  };
});
const sendPrompt = vi.fn();
vi.mock("./agent", () => ({ sendPrompt, useAgent: (pick: (s: { working: boolean }) => unknown) => pick({ working: false }) }));
const { findProjects, parseResults } = await import("./tests");
const { TestsPanel } = await import("./TestsPanel");
const { useStudio } = await import("./store");

const short = (r: ReturnType<typeof parseResults>) => r?.map((c) => `${c.status} ${c.name} @${c.file ?? "?"}:${c.line ?? "?"}`);

it("reads what each tool really prints", () => {
  expect(short(parseResults("vitest", VITEST, "c:\\My shop", "web"))).toEqual(["passed sum works @web/src/a.test.ts:?", "skipped sum later @web/src/a.test.ts:?", "failed sum fails @web/src/a.test.ts:3", "failed b.test.ts @web/src/b.test.ts:?"]);
  const py = parseResults("pytest", PYTEST.replaceAll("\n", "\r\n"), "/work", "py")!;
  expect(short(py)).toEqual([
    "passed test_ok @py/tests/test_a.py:?",
    "passed test_p[c] @py/tests/test_a.py:?",
    "skipped tests/test_a.py @py/tests/test_a.py:?",
    "failed tests/test_b.py @py/tests/test_b.py:1",
    "failed test_err @py/tests/test_a.py:10",
    "failed TestX::test_in @py/tests/test_a.py:3",
    "failed test_p[a b] @py/tests/test_a.py:8",
  ]);
  expect(py[3]!.message).toContain("No module named 'nothere'");
  expect(short(parseResults("cargo", CARGO, "/w", "rs", ["rs/src/lib.rs"]))).toEqual(["skipped tests::later @?:?", "failed tests::bad @rs/src/lib.rs:8", "passed tests::good @?:?", "passed tests::boom @?:?"]);
  expect(short(parseResults("go", GO, "/w", "", ["a_test.go", "sub/b_test.go"]))).toEqual(["failed ex.com/m/sub (did not build) @sub/b_test.go:5", "passed ex.com/m TestGood @?:?", "failed ex.com/m TestBad/in @a_test.go:7", "failed ex.com/m TestBad @?:?"]);
  expect(parseResults("vitest", "command not found", "/w", "")).toBeNull();
});

it("finds test projects in a folder with several", async () => {
  Object.assign(disk, {
    "pnpm-lock.yaml": "",
    "package.json": '{"devDependencies":{"typescript":"1"}}',
    "web/package.json": '{"devDependencies":{"vitest":"4"}}',
    "old/package.json": '{"dependencies":{"jest":"29"}}',
    "bad/package.json": "{",
    "Cargo.toml": "",
    "crates/a/Cargo.toml": "",
    "ml/pyproject.toml": "",
    "ml/tests/test_a.py": "",
    "svc/go.mod": "",
    "svc/a_test.go": "",
    "nogotests/go.mod": "",
  });
  expect((await findProjects("/w")).map((p) => `${p.runner} ${p.dir}`)).toEqual(["vitest web", "jest old", "pytest ml", "cargo ", "go svc"]);
});

it("runs tests, opens the failing line, runs one file again, and hands failures to the assistant", async () => {
  for (const k of Object.keys(disk)) delete disk[k];
  Object.assign(disk, { "web/package.json": '{"devDependencies":{"vitest":"5"}}', "web/node_modules/.pexveth-tests.json": VITEST });
  useStudio.getState().openRoot({ path: "C:\\My shop", name: "My shop", trusted: true } as never);
  // An old report on disk is not a result.
  prints = () => ["vitest is not installed\n", 1];
  render(<TestsPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "Run all" }));
  await screen.findByText(/vitest is not installed/);
  prints = () => ["JSON report written to C:/My shop/web/node_modules/.pexveth-tests.json\n", 1];
  fireEvent.click(screen.getByRole("button", { name: "Run all" }));
  const sum = async (text: string) => waitFor(() => expect(document.querySelector(".tests__sum")?.textContent).toBe(text));
  await sum("2 failed 1 passed, 1 skipped");
  expect(spawned[0]).toEqual(["web", "npx --no-install vitest run --reporter=json --outputFile=node_modules/.pexveth-tests.json"]);

  fireEvent.click(screen.getByRole("button", { name: /sum fails/ }));
  expect(useStudio.getState().reveal).toEqual({ path: "web/src/a.test.ts", line: 3 });
  fireEvent.click(screen.getByRole("button", { name: "Fix with the assistant" }));
  expect(sendPrompt.mock.calls[0]![0]).toMatch(/sum fails \(web\/src\/a\.test\.ts:3\)[\s\S]*expected 1 to be 2/);

  const fixed = JSON.parse(VITEST) as { testResults: { name: string; assertionResults: { status: string; failureMessages: string[] }[] }[] };
  fixed.testResults = fixed.testResults.filter((f) => f.name.endsWith("a.test.ts"));
  for (const t of fixed.testResults[0]!.assertionResults) Object.assign(t, { status: "passed", failureMessages: [] });
  disk["web/node_modules/.pexveth-tests.json"] = JSON.stringify(fixed);
  fireEvent.click(screen.getByRole("button", { name: "Run web/src/a.test.ts" }));
  await sum("1 failed 3 passed");
  expect(spawned.at(-1)![1]).toMatch(/ "src\/a\.test\.ts"$/);

  act(() => useStudio.getState().setRootTrusted(false));
  expect(screen.queryByRole("button", { name: "Run all" })).toBeNull();
});
