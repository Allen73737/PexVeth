import { isSecretFile } from "./completion";

const MAX_SELECTION_CONTEXT = 8_000;

export const CONTEXT_LIMITS = { active: 30_000, other: 12_000, total: 60_000 } as const;

export interface ContextResult {
  text: string;
  /** Files whose text was sent (active first). */
  included: string[];
  /** Open files left out because the budget ran out; only their names were sent. */
  omitted: string[];
}

type ContextTab = { path: string; content: string; status: string; binary: boolean };

/**
 * Builds the context from what the user has open: the active file, then other open text files,
 * within a size budget. Only files the user opened are ever sent.
 */
export function buildContext(
  projectName: string,
  tabs: ContextTab[],
  activePath: string | null,
  selection: string,
  limits: { active: number; other: number; total: number } = CONTEXT_LIMITS,
): ContextResult {
  // Keys and passwords stay here even when their file is open.
  const readable = tabs.filter((t) => t.status === "ready" && !t.binary && !isSecretFile(t.path));
  const ordered = [...readable.filter((t) => t.path === activePath), ...readable.filter((t) => t.path !== activePath)];
  const parts = [`Project: ${projectName}`];
  const included: string[] = [];
  const omitted: string[] = [];
  let used = 0;
  for (const tab of ordered) {
    const active = tab.path === activePath;
    const cap = active ? limits.active : limits.other;
    const body = tab.content.length > cap ? `${tab.content.slice(0, cap)}\n… (truncated)` : tab.content;
    if (used + body.length > limits.total && included.length > 0) {
      omitted.push(tab.path);
      continue;
    }
    used += body.length;
    included.push(tab.path);
    parts.push(`${active ? "Active file" : "Open file"}: ${tab.path}\n\`\`\`\n${body}\n\`\`\``);
  }
  const unread = tabs.filter((t) => !readable.includes(t)).map((t) => t.path);
  const named = [...omitted, ...unread];
  if (named.length) parts.push(`Also open (contents not included): ${named.slice(0, 20).join(", ")}`);
  if (selection.trim()) parts.push(`Selected text:\n\`\`\`\n${selection.slice(0, MAX_SELECTION_CONTEXT)}\n\`\`\``);
  return { text: parts.join("\n\n"), included, omitted };
}
