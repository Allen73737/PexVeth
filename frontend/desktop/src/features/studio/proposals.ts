/**
 * The assistant's change format. The model is asked to put each proposed file in a fenced block
 * whose info string is `pexveth-file path=<relative path>` (full new contents), and each proposed
 * command in a `pexveth-run` block. Nothing in a reply is ever applied or run automatically:
 * proposals are rendered for review, and only an explicit click applies or runs one.
 */

export type Proposal =
  | { kind: "file"; path: string; content: string }
  | { kind: "run"; command: string }
  | { kind: "read"; path: string }
  | { kind: "search"; query: string }
  | { kind: "list"; dir: string };

export type ReplyPart = { kind: "text"; text: string } | { kind: "proposal"; proposal: Proposal; complete: boolean };

const FENCE = /^(`{3,})pexveth-(file|run|read|search|list)\b([^\n]*)\n/;

/** Reject paths that try to leave the workspace; Rust enforces this again on write. */
export function safeRelativePath(raw: string): string | null {
  const path = raw.trim().replace(/^["']|["']$/g, "").replace(/\\/g, "/").replace(/^\.\//, "");
  if (!path || path.startsWith("/") || /^[a-z]:/i.test(path) || path.split("/").some((p) => p === ".." || p === "")) return null;
  return path;
}

/**
 * Split a (possibly still streaming) reply into prose and proposals. An unterminated block at the
 * end is returned with `complete: false` so the UI can show it as in progress, not actionable.
 */
export function parseReply(text: string): ReplyPart[] {
  const parts: ReplyPart[] = [];
  let rest = text;
  for (;;) {
    const lineStart = rest.search(/(^|\n)`{3,}pexveth-(file|run|read|search|list)\b/);
    if (lineStart < 0) break;
    const at = rest[lineStart] === "\n" ? lineStart + 1 : lineStart;
    const head = FENCE.exec(rest.slice(at));
    if (!head) break;
    if (at > 0) parts.push({ kind: "text", text: rest.slice(0, at) });
    const [header, fence, kind, info] = head;
    const bodyStart = at + header.length;
    const close = rest.indexOf(`\n${fence}`, bodyStart - 1);
    const complete = close >= 0;
    let body = complete ? rest.slice(bodyStart, close) : rest.slice(bodyStart);
    if (complete && body.startsWith("\n")) body = body.slice(1);
    rest = complete ? rest.slice(close + 1 + fence!.length).replace(/^[^\n]*\n?/, "") : "";

    if (kind === "file") {
      const path = safeRelativePath(/path=("[^"]+"|\S+)/.exec(info ?? "")?.[1] ?? "");
      if (path) parts.push({ kind: "proposal", proposal: { kind: "file", path, content: complete ? `${body}\n` : body }, complete });
      else parts.push({ kind: "text", text: "(The assistant proposed a file outside this folder; it was ignored.)\n" });
    } else if (kind === "read") {
      const raw = /path=("[^"]+"|\S+)/.exec(info ?? "")?.[1] ?? body.trim();
      const path = safeRelativePath(raw);
      if (path) parts.push({ kind: "proposal", proposal: { kind: "read", path }, complete });
    } else if (kind === "search") {
      const query = (/query=("[^"]+"|\S+)/.exec(info ?? "")?.[1] ?? body.trim()).replace(/^["']|["']$/g, "");
      if (query) parts.push({ kind: "proposal", proposal: { kind: "search", query }, complete });
    } else if (kind === "list") {
      const raw = (/dir=("[^"]+"|\S+)/.exec(info ?? "")?.[1] ?? body.trim()).replace(/^["']|["']$/g, "");
      const dir = raw === "" || raw === "." ? "" : safeRelativePath(raw);
      if (dir !== null) parts.push({ kind: "proposal", proposal: { kind: "list", dir }, complete });
    } else {
      const command = body.trim();
      if (command && !command.includes("\n")) parts.push({ kind: "proposal", proposal: { kind: "run", command }, complete });
      else if (command) parts.push({ kind: "text", text: "(The assistant proposed a multi-line command; only single commands can be run.)\n" });
    }
    if (!complete) break;
  }
  if (rest) parts.push({ kind: "text", text: rest });
  return parts;
}

export const ASSISTANT_MODES = {
  ask: "Ask",
  agent: "Agent",
} as const;
export type AssistantMode = keyof typeof ASSISTANT_MODES;

export function systemPrompt(mode: AssistantMode, workspaceName: string, autopilot = false): string {
  const base = [
    `You are PexVeth Studio's coding assistant, working in the user's project "${workspaceName}".`,
    "Be precise and concise. Use Markdown. Quote code in fenced blocks with a language tag.",
    "Never invent file contents you have not been shown; say what you need to see instead.",
  ];
  if (mode === "ask") {
    base.push("Answer questions and explain code. Do not propose file edits or commands in this mode.");
    return base.join("\n");
  }
  base.push(
    "You may propose changes. The user reviews each one and applies it with a click; nothing runs automatically.",
    ...(autopilot
      ? [
          "Autopilot workspace reading is ON: before proposing edits to files you haven't seen, you may request read-only project inspection using these blocks (the IDE runs them automatically and replies with the output):",
          "```pexveth-list dir=.\n```",
          "```pexveth-read path=relative/path/from/root.ext\n```",
          "```pexveth-search query=symbolName\n```",
          "Request at most 4 read/search/list blocks per turn, then wait for the results before writing your final proposals.",
        ]
      : []),
    "To propose a file change, output the COMPLETE new file in one block:",
    "```pexveth-file path=relative/path/from/project/root.ext",
    "...entire new file contents...",
    "```",
    "A change can span several files: use one block per file, each with the complete new contents. The user can apply them one by one or all together, in the order you list them.",
    "To propose a command (run in the project root on Windows cmd.exe), output exactly one command per block:",
    "```pexveth-run",
    "pnpm test",
    "```",
    "Keep proposals minimal and explain each in one or two sentences before the block. Never propose destructive commands (deleting files, force pushes, formatting disks) unless the user explicitly asked.",
  );
  return base.join("\n");
}
