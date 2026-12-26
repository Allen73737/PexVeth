/** What the assistant is told about the project before anything is asked: its rules and its files. */
import { isSecretFile } from "./completion";
import { indexFiles, readFile } from "./native";

/** Instructions projects keep for coding assistants, whichever tool they were written for. */
export const RULE_FILES = ["PEXVETH.md", "AGENTS.md", "CLAUDE.md", "GEMINI.md", ".cursorrules", ".windsurfrules", ".github/copilot-instructions.md"];
const MAX_RULES = 20_000;
const MAX_FILES_LISTED = 300;

export interface ProjectContext {
  text: string;
  /** Rule files that were found, for the user to see. */
  rules: string[];
  /** Every file, without those that hold secrets. */
  files: string[];
}

export async function projectContext(root: string): Promise<ProjectContext> {
  const files = (await indexFiles(root).catch(() => [])).filter((f) => !isSecretFile(f));
  const parts: string[] = [];
  const rules: string[] = [];
  const seen = new Set<string>();
  let left = MAX_RULES;
  for (const path of RULE_FILES) {
    const file = await readFile(root, path).catch(() => null);
    const text = file && !file.binary ? file.content.trim() : "";
    // One file is often a copy of another.
    if (!text || seen.has(text) || left <= 0) continue;
    seen.add(text);
    rules.push(path);
    parts.push(`The project's rules, from ${path}. Follow them:\n${text.slice(0, left)}${text.length > left ? "\n… (cut short)" : ""}`);
    left -= text.length;
  }
  if (files.length) parts.push(`Files in the project:\n${outline(files)}`);
  return { text: parts.join("\n\n"), rules, files };
}

/** Every file of a small project; for a large one, its folders with how much is in them. */
export function outline(files: string[]): string {
  if (files.length <= MAX_FILES_LISTED) return files.join("\n");
  const counts = new Map<string, number>();
  for (const f of files) {
    const parts = f.split("/");
    const dir = parts.length === 1 ? f : `${parts.slice(0, Math.min(3, parts.length - 1)).join("/")}/`;
    counts.set(dir, (counts.get(dir) ?? 0) + 1);
  }
  const all = [...counts].sort((a, b) => a[0].localeCompare(b[0]));
  const lines = all.slice(0, MAX_FILES_LISTED).map(([dir, n]) => (dir.endsWith("/") ? `${dir} (${n} file${n === 1 ? "" : "s"})` : dir));
  return `${lines.join("\n")}${all.length > lines.length ? `\n… and ${all.length - lines.length} more folders` : ""}\n(${files.length} files in all; list a folder to see more)`;
}
