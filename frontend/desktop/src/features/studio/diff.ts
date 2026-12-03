/** Line diff for reviewing proposed changes (LCS over lines, with a size cap). */

export interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
  /** 1-based line numbers in the old and new text, when the line exists there. */
  oldLine?: number;
  newLine?: number;
}

/** Above this many cells (old lines × new lines) we skip LCS and show a whole-file replacement. */
const MAX_CELLS = 4_000_000;

export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = oldText === "" ? [] : oldText.replace(/\r\n/g, "\n").split("\n");
  const b = newText === "" ? [] : newText.replace(/\r\n/g, "\n").split("\n");

  // Trim common prefix and suffix first; most edits touch a small region.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const out: DiffLine[] = [];
  for (let i = 0; i < start; i++) out.push({ kind: "same", text: a[i]!, oldLine: i + 1, newLine: i + 1 });

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  if (midA.length * midB.length > MAX_CELLS) {
    midA.forEach((text, i) => out.push({ kind: "del", text, oldLine: start + i + 1 }));
    midB.forEach((text, i) => out.push({ kind: "add", text, newLine: start + i + 1 }));
  } else {
    // lcs[i][j] = LCS length of midA[i..] and midB[j..], stored flat.
    const w = midB.length + 1;
    const lcs = new Uint32Array((midA.length + 1) * w);
    for (let i = midA.length - 1; i >= 0; i--) {
      for (let j = midB.length - 1; j >= 0; j--) {
        lcs[i * w + j] = midA[i] === midB[j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < midA.length || j < midB.length) {
      if (i < midA.length && j < midB.length && midA[i] === midB[j]) {
        out.push({ kind: "same", text: midA[i]!, oldLine: start + i + 1, newLine: start + j + 1 });
        i++;
        j++;
      } else if (i < midA.length && (j >= midB.length || lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!)) {
        // Deletions before additions, as in conventional diffs.
        out.push({ kind: "del", text: midA[i]!, oldLine: start + i + 1 });
        i++;
      } else {
        out.push({ kind: "add", text: midB[j]!, newLine: start + j + 1 });
        j++;
      }
    }
  }

  for (let k = 0; k < a.length - endA; k++) {
    out.push({ kind: "same", text: a[endA + k]!, oldLine: endA + k + 1, newLine: endB + k + 1 });
  }
  return out;
}

export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.kind === "add") added++;
    else if (l.kind === "del") removed++;
  }
  return { added, removed };
}

/** Keep changed lines plus `context` lines around them; each skipped run becomes one `null` separator. */
export function withContext(lines: DiffLine[], context = 3): (DiffLine | null)[] {
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((l, i) => {
    if (l.kind === "same") return;
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = true;
  });
  const out: (DiffLine | null)[] = [];
  let skipped = false;
  lines.forEach((l, i) => {
    if (keep[i]) {
      if (skipped) out.push(null);
      skipped = false;
      out.push(l);
    } else skipped = true;
  });
  if (skipped && out.length > 0) out.push(null);
  return out;
}
