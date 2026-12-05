/**
 * The terminal's `cd`. Each command runs in its own process, so PexVeth keeps the working folder
 * itself and starts the next command there. It never leaves the project folder.
 */
export type CdResult = { kind: "print" } | { kind: "move"; dir: string } | { kind: "error"; message: string };

const CD = /^(?:cd|chdir)(?:\s+(?:\/d\s+)?(.*))?$/i;

/** `null` when the line isn't a `cd` on its own (e.g. `cd src && pnpm test` runs as typed). */
export function parseCd(line: string): string | null {
  const t = line.trim();
  if (/[&|<>]/.test(t)) return null;
  const m = CD.exec(t);
  if (!m) return null;
  return (m[1] ?? "").trim();
}

/** Resolves a `cd` argument against the current folder (both relative to the project root, `/`-separated). */
export function resolveCd(current: string, rawArg: string): CdResult {
  const arg = rawArg.replace(/^"(.*)"$/, "$1").trim().replace(/\\/g, "/");
  if (!arg) return { kind: "print" };
  if (/^[a-z]:/i.test(arg) || arg.startsWith("/") || arg.startsWith("~")) {
    return { kind: "error", message: "The terminal stays inside the project folder. Use a path relative to it, e.g. cd src or cd .." };
  }
  const parts = current ? current.split("/") : [];
  for (const part of arg.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return { kind: "error", message: "That's outside the project folder." };
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return { kind: "move", dir: parts.join("/") };
}
