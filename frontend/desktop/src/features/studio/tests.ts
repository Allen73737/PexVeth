/** Finds a project's tests, runs them with its own tools, and reads what came out. */
import { create } from "zustand";
import { errorMessage, indexFiles, readFile } from "./native";
import { runCommand } from "./race";
import { joinRoot, useStudio } from "./store";

type Runner = "vitest" | "jest" | "pytest" | "cargo" | "go";
export interface TestProject {
  /** Relative to the open folder; "" is the folder itself. */
  dir: string;
  runner: Runner;
  command: string;
}
export interface TestCase {
  name: string;
  /** Relative to the open folder, when the tool says it. */
  file: string | null;
  line: number | null;
  status: "passed" | "failed" | "skipped";
  message?: string;
}
export interface TestRun {
  state: "running" | "done" | "error";
  cases: TestCase[];
  /** Why there is no result, with the end of what the tool printed. */
  error?: string;
  /** Only this file was run; the other results are from before. */
  only?: string;
}

/** Newer versions only write a file, older ones do either; this folder is never part of a project's history. */
const VITEST_REPORT = "node_modules/.pexveth-tests.json";
const MAX_PROJECTS = 20;
const KEEP = 8_000_000;
const keyOf = (p: TestProject) => `${p.runner}:${p.dir}`;

const dirOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export async function findProjects(root: string): Promise<TestProject[]> {
  const files = await indexFiles(root);
  const has = new Set(files);
  const top = (name: string) => {
    const dirs = files.filter((f) => f === name || f.endsWith(`/${name}`)).map(dirOf);
    // One inside another is covered by the outer one.
    return dirs.filter((d) => !dirs.some((o) => o !== d && (o === "" || d.startsWith(`${o}/`))));
  };
  const exec = has.has("pnpm-lock.yaml") ? "pnpm exec" : has.has("yarn.lock") ? "yarn" : has.has("bun.lock") || has.has("bun.lockb") ? "bun x --no-install" : "npx --no-install";
  const out: TestProject[] = [];
  for (const path of files.filter((f) => /(^|\/)package\.json$/.test(f)).slice(0, 60)) {
    const pkg = await readFile(root, path).then((f) => JSON.parse(f.content) as Record<string, Record<string, string> | undefined>).catch(() => null);
    const uses = { ...pkg?.dependencies, ...pkg?.devDependencies };
    if (uses.vitest) out.push({ dir: dirOf(path), runner: "vitest", command: `${exec} vitest run --reporter=json --outputFile=${VITEST_REPORT}` });
    else if (uses.jest) out.push({ dir: dirOf(path), runner: "jest", command: `${exec} jest --json` });
  }
  const python = files.filter((f) => /(^|\/)(test_[^/]*|[^/]*_test)\.py$/.test(f));
  if (python.length) {
    const homes = [...new Set(["pyproject.toml", "pytest.ini", "setup.py"].flatMap(top))].filter((d) => python.some((f) => d === "" || f.startsWith(`${d}/`)));
    for (const dir of homes.length && !homes.includes("") ? homes : [""]) out.push({ dir, runner: "pytest", command: "python -m pytest -q -rA --tb=short --continue-on-collection-errors" });
  }
  for (const dir of top("Cargo.toml")) out.push({ dir, runner: "cargo", command: "cargo test --no-fail-fast" });
  // Unlike crates, a Go module inside another is on its own.
  for (const dir of files.filter((f) => /(^|\/)go\.mod$/.test(f)).map(dirOf)) if (files.some((f) => f.endsWith("_test.go") && (!dir || f.startsWith(`${dir}/`)))) out.push({ dir, runner: "go", command: "go test -json ./..." });
  return out.slice(0, MAX_PROJECTS);
}

// ------------------------------------------------------------------ reading results

// eslint-disable-next-line no-control-regex
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").replace(/\r/g, "");
const slashes = (s: string) => s.replace(/\\/g, "/");
const under = (dir: string, path: string) => (dir ? `${dir}/${path}` : path);

/** The results in a tool's output, or null when there are none to be read. Paths come out relative to `root`. */
export function parseResults(runner: Runner, output: string, root: string, dir: string, files: string[] = []): TestCase[] | null {
  const text = plain(output);
  const cases = runner === "vitest" || runner === "jest" ? readJson(text, root) : runner === "pytest" ? readPytest(text, dir) : runner === "cargo" ? readCargo(text, dir, files) : readGo(text, dir, files);
  return cases?.length ? cases : null;
}

function readJson(text: string, root: string): TestCase[] | null {
  type Report = { testResults: { name: string; message?: string; assertionResults: { fullName: string; status: string; failureMessages?: string[] | null }[] }[] };
  for (const line of text.split("\n")) {
    if (!line.startsWith("{") || !line.includes('"testResults"')) continue;
    let report: Report;
    try {
      report = JSON.parse(line) as Report;
    } catch {
      continue;
    }
    const base = `${slashes(root).replace(/\/$/, "")}/`;
    return report.testResults.flatMap((f): TestCase[] => {
      const full = slashes(f.name);
      const file = full.toLowerCase().startsWith(base.toLowerCase()) ? full.slice(base.length) : null;
      const name = full.slice(full.lastIndexOf("/") + 1);
      // A file that breaks before its first test.
      if (!f.assertionResults.length) return f.message ? [{ name, file, line: lineIn(f.message, name), status: "failed", message: plain(f.message) }] : [];
      return f.assertionResults.map((t) => {
        const message = plain((t.failureMessages ?? []).join("\n"));
        const failed = t.status === "failed";
        return { name: t.fullName, file, line: failed ? lineIn(message, name) : null, status: failed ? "failed" : t.status === "passed" ? "passed" : "skipped", ...(failed ? { message } : {}) };
      });
    });
  }
  return null;
}
function lineIn(message: string, file: string): number | null {
  const at = message.indexOf(`${file}:`);
  return at < 0 ? null : Number(/^\d+/.exec(message.slice(at + file.length + 1))?.[0] ?? 0) || null;
}

function readPytest(text: string, dir: string): TestCase[] {
  const details = new Map<string, string>();
  for (const m of text.matchAll(/^_{3,} (.+?) _{3,}\n([\s\S]*?)(?=^_{3,} .+ _{3,}$|^={3,})/gm)) details.set(m[1]!.replace(/^ERROR (?:at \w+ of|collecting) /, ""), m[2]!.trim());
  return [...text.matchAll(/^(PASSED|FAILED|ERROR|SKIPPED|XFAIL|XPASS) (?:\[\d+\] )?(\S+?\.py)(?:::(.+?)|:\d+: .*)?(?: - (.*))?$/gm)].map((m) => {
    const [, result, path, test, why] = m;
    const file = slashes(path!);
    const failed = result === "FAILED" || result === "ERROR";
    const message = details.get(test?.replace(/::/g, ".") ?? "") ?? details.get(file) ?? why ?? "";
    return { name: test ?? file, file: under(dir, file), line: failed ? lineIn(slashes(message), file.slice(file.lastIndexOf("/") + 1)) : null, status: failed ? "failed" : result === "SKIPPED" ? "skipped" : "passed", ...(failed ? { message } : {}) };
  });
}

/** A path a tool printed, looked up among the project's files. */
const findFile = (files: string[], dir: string, printed: string) => {
  const p = slashes(printed);
  return files.find((f) => f === under(dir, p)) ?? files.find((f) => f.startsWith(dir) && f.endsWith(`/${p}`)) ?? null;
};

function readCargo(text: string, dir: string, files: string[]): TestCase[] {
  const details = new Map<string, string>();
  for (const m of text.matchAll(/^---- (\S+) stdout ----\n([\s\S]*?)(?=^---- \S+ stdout ----$|^failures:$)/gm)) details.set(m[1]!, m[2]!.trim());
  return [...text.matchAll(/^test (.+?)(?: - should panic)? \.\.\. (ok|FAILED|ignored)/gm)].map((m) => {
    const failed = m[2] === "FAILED";
    const message = details.get(m[1]!) ?? "";
    const at = /panicked at (.+?):(\d+):\d+/.exec(message);
    return { name: m[1]!, file: at ? findFile(files, dir, at[1]!) : null, line: at ? Number(at[2]) : null, status: failed ? "failed" : m[2] === "ok" ? "passed" : "skipped", ...(failed ? { message } : {}) };
  });
}

function readGo(text: string, dir: string, files: string[]): TestCase[] {
  const said = new Map<string, string>();
  const out: TestCase[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    let e: { Action?: string; Package?: string; ImportPath?: string; Test?: string; Output?: string };
    try {
      e = JSON.parse(line) as typeof e;
    } catch {
      continue;
    }
    const pack = e.Package ?? e.ImportPath?.replace(/ \[.*/, "") ?? "";
    const key = `${pack} ${e.Test ?? ""}`;
    if (e.Output) said.set(key, (said.get(key) ?? "") + e.Output);
    // A package fails with its tests; on its own it means that it didn't build.
    const alone = !e.Test && e.Action === "fail" && !out.some((c) => c.status === "failed" && c.name.startsWith(`${pack} `));
    if (!(e.Test || alone) || !["pass", "fail", "skip"].includes(e.Action ?? "")) continue;
    const failed = e.Action === "fail";
    const message = (said.get(key) ?? "").trim();
    const at = failed ? /([\w./-]+\.go):(\d+)/.exec(message) : null;
    out.push({ name: `${pack} ${e.Test ?? "(did not build)"}`, file: at ? findFile(files, dir, at[1]!.replace(/^\.\//, "")) : null, line: at ? Number(at[2]) : null, status: failed ? "failed" : e.Action === "pass" ? "passed" : "skipped", ...(failed ? { message } : {}) });
  }
  return out;
}

// ------------------------------------------------------------------ running

export const useTests = create<{ projects: TestProject[] | null; runs: Record<string, TestRun> }>()(() => ({ projects: null, runs: {} }));
const stops = new Map<string, AbortController>();
export const runOf = (p: TestProject, runs: Record<string, TestRun>) => runs[keyOf(p)];
export const stopTests = (p: TestProject) => stops.get(keyOf(p))?.abort();

/** Tools that can run one file, named relative to the project. */
export const canRunFile = (p: TestProject) => p.runner === "vitest" || p.runner === "jest" || p.runner === "pytest";

export async function runTests(p: TestProject, file?: string): Promise<void> {
  const root = useStudio.getState().root;
  const key = keyOf(p);
  if (!root?.trusted || stops.has(key)) return;
  // cmd.exe would read more than a name into these.
  if (file && /["%&|<>^\n]/.test(file)) return;
  const stop = new AbortController();
  stops.set(key, stop);
  const before = useTests.getState().runs[key]?.cases ?? [];
  const show = (run: TestRun) => useStudio.getState().root?.path === root.path && useTests.setState((s) => ({ runs: { ...s.runs, [key]: run } }));
  show({ state: "running", cases: before, ...(file ? { only: file } : {}) });
  try {
    const inside = file && (p.dir ? file.slice(p.dir.length + 1) : file);
    const { output, stdout } = await runCommand(root.path, inside ? `${p.command} "${inside}"` : p.command, stop.signal, p.dir, KEEP);
    const files = p.runner === "cargo" || p.runner === "go" ? await indexFiles(root.path) : [];
    let report = p.runner === "cargo" ? output : stdout;
    // Only when this run wrote it, not one before.
    if (p.runner === "vitest" && plain(output).includes("JSON report written to")) report = (await readFile(root.path, under(p.dir, VITEST_REPORT))).content;
    const cases = parseResults(p.runner, report, root.path, p.dir, files);
    if (!cases) show({ state: "error", cases: [], error: plain(output).trim().slice(-3_000) || "It printed nothing." });
    else show({ state: "done", cases: file ? [...before.filter((c) => c.file !== file), ...cases] : cases });
  } catch (err) {
    show(stop.signal.aborted ? { state: "done", cases: before } : { state: "error", cases: before, error: errorMessage(err) });
  } finally {
    stops.delete(key);
  }
}

// Results belong to one folder.
useStudio.subscribe((s, old) => {
  if (s.root?.path === old.root?.path) return;
  for (const stop of stops.values()) stop.abort();
  useTests.setState({ projects: null, runs: {} });
});

export const shownDir = (root: string, p: TestProject) => (p.dir ? p.dir : (joinRoot(root, "").split(/[\\/]/).pop() ?? root));
