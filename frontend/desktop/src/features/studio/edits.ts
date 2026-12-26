/**
 * Changing part of a file: the lines to find, and the lines to put there. Cheaper than writing the
 * whole file again, works on files too long for that, and can't drop lines nobody looked at.
 */
export interface Hunk {
  find: string;
  replace: string;
}

const HUNK = /^<{5,9}[^\n]*\n([\s\S]*?)^={5,9}[ \t]*\n([\s\S]*?)^>{5,9}[^\n]*$/gm;

/** The find-and-replace pairs of an edit block. Empty when it isn't written as asked. */
export function parseHunks(body: string): Hunk[] {
  return [...body.replace(/\r\n/g, "\n").matchAll(HUNK)].map((m) => ({ find: m[1]!, replace: m[2]! }));
}

const toLines = (s: string) => (s === "" ? [] : s.replace(/\n$/, "").split("\n"));

/** The file with every hunk applied, in order. Throws in words the model can act on; nothing is guessed. */
export function applyHunks(text: string, hunks: Hunk[]): string {
  if (!hunks.length) throw new Error("The edit has no find-and-replace part.");
  let now = text.replace(/\r\n/g, "\n");
  hunks.forEach((h, i) => {
    const which = hunks.length > 1 ? `Part ${i + 1}: ` : "";
    const find = toLines(h.find);
    if (!find.some((l) => l.trim())) {
      if (now.trim()) throw new Error(`${which}the text to find is empty, but the file isn't.`);
      now = h.replace;
      return;
    }
    const lines = now.split("\n");
    const places = (same: (a: string, b: string) => boolean) => {
      const at: number[] = [];
      for (let l = 0; l + find.length <= lines.length; l++) if (find.every((f, k) => same(lines[l + k]!, f))) at.push(l);
      return at;
    };
    let at = places((a, b) => a === b);
    // Spaces at the ends of lines are easy to lose and rarely matter.
    if (!at.length) at = places((a, b) => a.trimEnd() === b.trimEnd());
    if (at.length === 1) {
      lines.splice(at[0]!, find.length, ...toLines(h.replace));
      now = lines.join("\n");
      return;
    }
    if (at.length > 1) throw new Error(`${which}the text to find is there ${at.length} times. Include more of the lines around it.`);
    // Part of one line.
    const piece = find.join("\n");
    const first = now.indexOf(piece);
    if (first >= 0 && now.indexOf(piece, first + 1) < 0) {
      now = now.slice(0, first) + toLines(h.replace).join("\n") + now.slice(first + piece.length);
      return;
    }
    throw new Error(first >= 0 ? `${which}the text to find is there more than once. Include more of the lines around it.` : `${which}the text to find isn't in the file. Read the file again and copy the lines exactly.`);
  });
  return withLineEndings(text, now);
}

/** Keeps a file's Windows line endings, which models drop. */
export function withLineEndings(before: string | null, after: string): string {
  return before?.includes("\r\n") ? after.replace(/\r?\n/g, "\r\n") : after;
}
