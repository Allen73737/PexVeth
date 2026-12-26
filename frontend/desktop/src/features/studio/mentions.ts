/** Naming files with @ in a message to the assistant. */
import { fuzzyScore } from "./QuickOpen";

/** The @word being typed at the cursor, and where it starts. */
export function mentionAt(text: string, cursor: number): { from: number; query: string } | null {
  const m = /(?:^|\s)@([^\s@"]*)$/.exec(text.slice(0, cursor));
  return m ? { from: cursor - m[1]!.length - 1, query: m[1]! } : null;
}

export function suggestFiles(files: string[], query: string, max = 8): string[] {
  return files
    .map((f) => ({ f, s: fuzzyScore(f, query) }))
    .filter((r): r is { f: string; s: number } => r.s !== null)
    .sort((a, b) => a.s - b.s)
    .slice(0, max)
    .map((r) => r.f);
}

export const mention = (path: string) => (/\s/.test(path) ? `@"${path}"` : `@${path}`);

/** The project's files a message names, each once. A name that isn't a file is just text. */
export function mentioned(text: string, files: string[]): string[] {
  const known = new Set(files);
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:^|\s)@(?:"([^"]+)"|(\S+))/g)) {
    // A sentence may end right after the name.
    for (const name of [m[1] ?? m[2]!, (m[2] ?? "").replace(/[.,;:!?)]+$/, "")]) if (known.has(name)) out.add(name);
  }
  return [...out];
}
