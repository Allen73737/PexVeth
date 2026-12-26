import type { CompleteCodeRequestSchema } from "@pexveth/api-contracts";
import type { z } from "zod";
import { parseModelRef, type ChatRouter } from "../../providers/router";

type Input = z.output<typeof CompleteCodeRequestSchema>;
const MAX_TOKENS = 160;
const MAX_LINES = 12;
const TIMEOUT_MS = 12_000;

const SYSTEM = `You complete code as the user types. You get a file with <CURSOR/> where they are typing. Reply with only the text to insert there: no explanation, no code fence, nothing that is already before or after the cursor. Finish the current statement or block, usually one line and never more than ${MAX_LINES}. Match the file's style and indentation. If nothing useful follows, reply with nothing.`;

/**
 * What to insert at the cursor. An Ollama model trained to fill gaps is asked that way, which is faster
 * and better; any other model gets a chat request (D-047).
 */
export class CodeCompleter {
  /** Ollama models that said they can't fill gaps, so they are asked through chat at once. */
  private readonly cannotFill = new Set<string>();

  constructor(
    private readonly router: ChatRouter,
    private readonly ollamaUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async complete(input: Input, requestId: string, abort: AbortSignal): Promise<{ text: string; model: string | null }> {
    const signal = AbortSignal.any([abort, AbortSignal.timeout(TIMEOUT_MS)]);
    const ref = parseModelRef(input.model);
    if (ref?.provider === "ollama" && !this.cannotFill.has(ref.modelId)) {
      const filled = await this.fill(ref.modelId, input, signal);
      if (filled !== null) return { text: tidy(filled, input.prefix, input.suffix), model: input.model };
    }
    let text = "";
    let model: string | null = null;
    for await (const e of this.router.stream({
      model: input.model,
      messages: [
        { role: "system", content: SYSTEM },
        {
          role: "user",
          content: [...input.context.map((c) => `<other_file path="${c.path}">\n${c.text}\n</other_file>`), `<file path="${input.path}">\n${input.prefix}<CURSOR/>${input.suffix}\n</file>`].join("\n\n"),
        },
      ],
      temperature: 0,
      maxOutputTokens: MAX_TOKENS,
      allowPaid: input.allowPaid,
      allowFallback: !ref,
      requestId,
      signal,
    })) {
      if (e.type === "route") {
        text = "";
        model = e.model;
      } else if (e.type === "delta") text += e.text;
    }
    return { text: tidy(text, input.prefix, input.suffix), model };
  }

  /** Null when this model can't do it. */
  private async fill(model: string, input: Input, signal: AbortSignal): Promise<string | null> {
    const res = await this.fetchImpl(`${this.ollamaUrl.replace(/\/v1\/?$/, "")}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, prompt: input.prefix, suffix: input.suffix || "\n", stream: false, options: { temperature: 0, num_predict: MAX_TOKENS } }),
      signal,
    }).catch((err: unknown) => {
      if (signal.aborted) throw err;
      return null;
    });
    if (!res?.ok) {
      if (res?.status === 400) this.cannotFill.add(model);
      return null;
    }
    const body = (await res.json()) as { response?: unknown };
    return typeof body.response === "string" ? body.response : null;
  }
}

/** Removes what models add against instructions: fences, thoughts, a repeat of the line so far or of what follows. */
export function tidy(raw: string, prefix: string, suffix: string): string {
  let text = raw.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").replace(/<\/?CURSOR\/?>/g, "");
  const fence = /^\s*```[^\n]*\n([\s\S]*?)(?:\n```|$)/.exec(text);
  if (fence) text = fence[1]!;
  const line = prefix.slice(prefix.lastIndexOf("\n") + 1);
  // "const a = " answered with "const a = 1" means "1".
  if (line.trim() && text.trimStart().startsWith(line.trimStart())) text = text.trimStart().slice(line.trimStart().length);
  text = text.split("\n").slice(0, MAX_LINES).join("\n").trimEnd();
  // Drop an ending the file already has after the cursor, such as a closing bracket.
  const after = suffix.trimStart();
  for (let n = Math.min(text.length, after.length); n > 0; n--) {
    const same = after.slice(0, n);
    if (!text.endsWith(same)) continue;
    // Brackets alone are a repeat only if the file wasn't waiting for them to be closed.
    if (!/^[)\]};,\s]+$/.test(same) || closes(text) > Math.max(0, -closes(prefix + suffix))) text = text.slice(0, -n).trimEnd();
    break;
  }
  return text.trim() ? text : "";
}

/** How many more brackets are closed than opened. */
const closes = (code: string) => (code.match(/[)\]}]/g)?.length ?? 0) - (code.match(/[([{]/g)?.length ?? 0);
