/**
 * What the assistant may do in Studio without asking (D-053). Files it reads and output it sees can
 * contain text written to mislead it, so this is a short list of what is allowed, never a list of
 * what is forbidden. Everything else waits for a click.
 */
import { isSecretFile } from "./completion";
import { RULE_FILES } from "./project-context";

export const LEVELS = {
  ask: { label: "Ask each time", hint: "Every change and command waits for your click." },
  edits: { label: "Edit freely", hint: "Changes files by itself, each with Undo. Commands wait for your click." },
  auto: { label: "Edit and test", hint: "Changes files and runs the project's tests, checks and builds by itself. That runs code it may have just written. Other commands wait for your click." },
} as const;
export type Level = keyof typeof LEVELS;

/** Files that make something run later, or steer assistants, are always the user's to approve. */
export function mayEdit(level: Level, path: string): boolean {
  if (level === "ask" || isSecretFile(path)) return false;
  const p = path.replace(/\\/g, "/").toLowerCase();
  return !/(^|\/)(\.git|\.husky|\.github|\.vscode|\.idea)\//.test(p) && !/(^|\/)(\.gitattributes|\.gitmodules|\.gitlab-ci\.yml|package\.json)$/.test(p) && !RULE_FILES.some((r) => p.endsWith(r.toLowerCase()));
}

const SCRIPT = "(test|tests|lint|typecheck|type-check|check|build)(:(unit|ci|types|lint))?";
const CHECKS = [
  new RegExp(`^(npm|pnpm|yarn|bun) (run )?${SCRIPT}( |$)`),
  /^(pytest|python -m pytest|py -m pytest|ruff check|mypy)( |$)/,
  /^cargo (test|check|build|clippy)( |$)/,
  /^go (test|build|vet)( |$)/,
  /^dotnet (test|build)( |$)/,
  /^(mvn|gradle|\.\\gradlew|gradlew) (test|build)( |$)/,
  /^git (status|diff|log)( |$)/,
];

/** Runs without a click: a known check, on this folder, with nothing chained to it. */
export function isCheck(command: string): boolean {
  const c = command.trim();
  // Only plain words: no chaining, redirection, variables or quotes for cmd.exe to interpret.
  if (!/^[\w ./\\:@=,*-]+$/.test(c) || !CHECKS.some((r) => r.test(c))) return false;
  return !c.split(/[ =]/).some((word) => /^[a-z]:|^[\\/]/i.test(word) || word.split(/[\\/]/).includes("..") || /^--?(o|output|ext-diff|no-index|fix|config|rootdir|p|toolexec|exec|overflow)$/i.test(word));
}

export const mayRun = (level: Level, command: string, allowed: string[]): boolean => allowed.includes(command) || (level === "auto" && isCheck(command));
