import { API_PATHS, type ChatTurn } from "@pexveth/api-contracts";
import { sessionActions } from "../../stores/session";
import { readEvents } from "../chat/api";
import { gitDiff, listDir, readFile } from "./native";

/** Limits that keep a review inside what free models accept. */
const MAX_DIFF_CHARS = 60_000;
const MAX_FILES = 30;
const MAX_FIX_FILE_CHARS = 30_000;
const MAX_FIX_FILES = 6;

export interface Finding {
  severity: "high" | "medium" | "low";
  file: string | null;
  line: number | null;
  title: string;
  detail: string;
}

export interface Review {
  summary: string;
  findings: Finding[];
}

/** The project's usual test command, from the files at its root. The user can change it. */
export async function detectTestCommand(root: string): Promise<string> {
  const names = new Set((await listDir(root, "").catch(() => [])).map((e) => e.name));
  if (names.has("package.json")) {
    const pkg = await readFile(root, "package.json").catch(() => null);
    let scripts: Record<string, string> = {};
    try {
      scripts = (JSON.parse(pkg?.content ?? "{}") as { scripts?: Record<string, string> }).scripts ?? {};
    } catch {
      // unreadable package.json: fall through to the default
    }
    const pm = names.has("pnpm-lock.yaml") ? "pnpm" : names.has("yarn.lock") ? "yarn" : names.has("bun.lockb") || names.has("bun.lock") ? "bun" : "npm";
    if (scripts.test && !/no test specified/.test(scripts.test)) return pm === "npm" ? "npm test" : `${pm} test`;
    if (scripts.typecheck) return `${pm} run typecheck`;
    if (scripts.build) return `${pm} run build`;
  }
  if (names.has("Cargo.toml")) return "cargo test";
  if (names.has("go.mod")) return "go test ./...";
  if (names.has("pyproject.toml") || names.has("pytest.ini") || names.has("setup.py")) return "python -m pytest";
  if ([...names].some((n) => n.endsWith(".sln") || n.endsWith(".csproj"))) return "dotnet test";
  if (names.has("pom.xml")) return "mvn test";
  if (names.has("build.gradle") || names.has("build.gradle.kts")) return "gradle test";
  return "";
}

/** The changes as one diff: tracked files from Git, new files in full. Cut short past the limits. */
export async function collectDiff(root: string, changes: { path: string; code: string }[]): Promise<{ text: string; files: string[]; cut: boolean }> {
  let text = "";
  let cut = false;
  const files: string[] = [];
  for (const c of changes.slice(0, MAX_FILES)) {
    if (text.length > MAX_DIFF_CHARS) {
      cut = true;
      break;
    }
    files.push(c.path);
    if (c.code === "??") {
      // A new folder is listed as "dir/": its files aren't read one by one here.
      const f = c.path.endsWith("/") ? null : await readFile(root, c.path).catch(() => null);
      if (f && !f.binary) text += `\n--- /dev/null\n+++ b/${c.path}\n${f.content.split("\n").map((l) => `+${l}`).join("\n")}\n`;
    } else {
      text += `\n${await gitDiff(root, c.path).catch(() => "")}`;
    }
  }
  if (changes.length > MAX_FILES) cut = true;
  if (text.length > MAX_DIFF_CHARS) {
    text = text.slice(0, MAX_DIFF_CHARS);
    cut = true;
  }
  return { text: text.trim(), files, cut };
}

/** Reads the review out of a model's answer: JSON, possibly wrapped in prose or a code fence. */
export function parseReview(answer: string): Review {
  const fenced = answer.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1];
  const first = answer.indexOf("{");
  const last = answer.lastIndexOf("}");
  for (const c of [fenced, answer, first >= 0 && last > first ? answer.slice(first, last + 1) : undefined]) {
    if (!c) continue;
    try {
      const raw = JSON.parse(c.trim()) as { summary?: unknown; findings?: unknown };
      const findings = Array.isArray(raw.findings) ? raw.findings : [];
      return {
        summary: typeof raw.summary === "string" ? raw.summary : "",
        findings: findings
          .filter((f): f is Record<string, unknown> => !!f && typeof f === "object")
          .map((f): Finding => ({
            severity: f.severity === "high" || f.severity === "low" ? f.severity : "medium",
            file: typeof f.file === "string" && f.file ? f.file : null,
            line: typeof f.line === "number" && f.line > 0 ? Math.floor(f.line) : null,
            title: String(f.title ?? f.issue ?? "Issue").slice(0, 200),
            detail: String(f.detail ?? f.fix ?? "").slice(0, 2_000),
          }))
          .sort((a, b) => rank(a.severity) - rank(b.severity)),
      };
    } catch {
      // try the next way of reading it
    }
  }
  // Not JSON: keep the prose rather than inventing findings.
  return { summary: answer.trim().slice(0, 4_000), findings: [] };
}
const rank = (s: Finding["severity"]) => (s === "high" ? 0 : s === "medium" ? 1 : 2);

export const REVIEW_PROMPT = `You review code changes before they are committed. Look for real problems only: bugs, crashes, security holes, data loss, broken edge cases, missing error handling, and tests that no longer match. Ignore style and personal taste.
Answer with JSON only, in this shape:
{"summary": "one or two sentences", "findings": [{"severity": "high" | "medium" | "low", "file": "path/in/repo", "line": 12, "title": "short problem", "detail": "why it is wrong and how to fix it"}]}
Use an empty findings list if nothing is wrong. Never invent problems to fill the list.`;

export const FIX_PROMPT = `You fix code so its tests pass and the listed problems go away, changing as little as possible.
For each file you change, give its complete new contents in a fenced block whose info string is pexveth-file path=<relative path>, like:
\`\`\`pexveth-file path=src/app.ts
...whole file...
\`\`\`
Before the blocks, explain the fix in a few sentences. Only change files you were shown. Don't propose commands.`;

export const COMMIT_PROMPT = `Write a Git commit message for this diff: a subject line under 72 characters in the imperative mood, then a blank line, then a short body saying what changed and why. Answer with the message only, no quotes or code fences.`;

/** Contents of the files a fix may change: those named in findings first, then the changed ones. */
export async function filesForFix(root: string, preferred: string[]): Promise<{ path: string; content: string }[]> {
  const out: { path: string; content: string }[] = [];
  for (const path of [...new Set(preferred)]) {
    if (out.length >= MAX_FIX_FILES) break;
    const f = await readFile(root, path).catch(() => null);
    if (f && !f.binary && f.content.length <= MAX_FIX_FILE_CHARS) out.push({ path, content: f.content });
  }
  return out;
}

export function fixRequest(diff: string, review: Review | null, testCommand: string, testOutput: string | null, files: { path: string; content: string }[]): string {
  const parts = [`The changes so far:\n\`\`\`diff\n${diff}\n\`\`\``];
  if (review?.findings.length) parts.push(`Problems a review found:\n${review.findings.map((f) => `- [${f.severity}] ${f.file ?? ""}${f.line ? `:${f.line}` : ""} ${f.title}: ${f.detail}`).join("\n")}`);
  if (testOutput !== null) parts.push(`\`${testCommand}\` failed. The end of its output:\n\`\`\`\n${testOutput.slice(-6_000)}\n\`\`\``);
  parts.push(`Current contents of the files you may change:\n${files.map((f) => `\`\`\`${f.path}\n${f.content}\n\`\`\``).join("\n")}`);
  return parts.join("\n\n");
}

/** One answer from the chosen model, through the same route as the assistant. */
export async function ask(system: string, user: string, options: { model: string; allowPaid: boolean; signal: AbortSignal }): Promise<string> {
  const messages: ChatTurn[] = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
  const res = await sessionActions.fetchStream(API_PATHS.chatStream, { model: options.model, messages, allowPaid: options.allowPaid, allowFallback: true }, options.signal);
  if (!res.body) throw new Error("The service returned an empty response.");
  let text = "";
  for await (const event of readEvents(res.body)) {
    if (event.type === "route") text = "";
    else if (event.type === "delta") text += event.text;
    else if (event.type === "error") throw new Error(event.message);
  }
  if (!text.trim()) throw new Error("The model gave no answer.");
  return text.trim();
}
