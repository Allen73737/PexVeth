export type ThinkChunk = { kind: "delta" | "reasoning"; text: string };

const OPEN = "<think>";
const CLOSE = "</think>";

/**
 * Splits streaming model output on `<think>…</think>` tags so reasoning models
 * that embed chain-of-thought in `content` stream cleanly as separate reasoning
 * events without leaking partial tag fragments.
 */
export class ThinkStreamParser {
  private inside = false;
  private buffer = "";
  private atStart = true;

  push(chunk: string): ThinkChunk[] {
    if (!chunk) return [];
    this.buffer += chunk;
    const out: ThinkChunk[] = [];

    while (this.buffer.length > 0) {
      if (this.inside) {
        const end = this.buffer.indexOf(CLOSE);
        if (end >= 0) {
          const text = this.buffer.slice(0, end);
          if (text) out.push({ kind: "reasoning", text });
          this.buffer = this.buffer.slice(end + CLOSE.length).replace(/^\n+/, "");
          this.inside = false;
          this.atStart = false;
          continue;
        }
        const keep = partialSuffix(this.buffer, CLOSE);
        const safe = this.buffer.slice(0, this.buffer.length - keep);
        if (safe) out.push({ kind: "reasoning", text: safe });
        this.buffer = this.buffer.slice(this.buffer.length - keep);
        break;
      }

      // Only strip leading whitespace before checking for an opening `<think>` at the start.
      if (this.atStart && !this.buffer.trim()) break;
      const start = this.buffer.indexOf(OPEN);
      if (start >= 0) {
        const before = this.buffer.slice(0, start);
        if (before && (!this.atStart || before.trim())) out.push({ kind: "delta", text: before });
        this.buffer = this.buffer.slice(start + OPEN.length).replace(/^\n+/, "");
        this.inside = true;
        this.atStart = false;
        continue;
      }
      const keep = partialSuffix(this.buffer, OPEN);
      const safe = this.buffer.slice(0, this.buffer.length - keep);
      if (safe) {
        out.push({ kind: "delta", text: safe });
        this.atStart = false;
      }
      this.buffer = this.buffer.slice(this.buffer.length - keep);
      break;
    }

    return out;
  }

  flush(): ThinkChunk[] {
    if (!this.buffer) return [];
    const out: ThinkChunk[] = [{ kind: this.inside ? "reasoning" : "delta", text: this.buffer }];
    this.buffer = "";
    return out;
  }
}

/** Longest suffix of `text` that is a proper prefix of `tag`. */
function partialSuffix(text: string, tag: string): number {
  const max = Math.min(text.length, tag.length - 1);
  for (let len = max; len > 0; len--) {
    if (text.endsWith(tag.slice(0, len))) return len;
  }
  return 0;
}

/** Extracts `<think>…</think>` blocks from a complete non-streaming reply. */
export function extractThinkBlocks(text: string): { content: string; reasoning: string } {
  const parser = new ThinkStreamParser();
  const chunks = [...parser.push(text), ...parser.flush()];
  let content = "";
  let reasoning = "";
  for (const c of chunks) {
    if (c.kind === "reasoning") reasoning += c.text;
    else content += c.text;
  }
  return { content: content.trimStart(), reasoning: reasoning.trim() };
}
