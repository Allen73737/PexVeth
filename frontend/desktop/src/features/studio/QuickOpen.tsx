import { useEffect, useMemo, useState } from "react";
import { File } from "lucide-react";
import { Dialog, Spinner } from "@pexveth/shared-ui";
import { errorMessage, indexFiles } from "./native";
import { useStudio } from "./store";

/** Characters skipped between subsequence matches of `q` in `text`, or null when `q` is not a subsequence. */
function gaps(text: string, q: string): number | null {
  let score = 0;
  let pos = -1;
  for (const ch of q) {
    const next = text.indexOf(ch, pos + 1);
    if (next < 0) return null;
    if (pos >= 0) score += next - pos - 1;
    else score += Math.min(next, 3); // a match at the start of the text ranks best
    pos = next;
  }
  return score;
}

/**
 * Lower is better; null means no match. A query that matches within the file name always beats
 * one that only matches across folders, so `button` finds `Button.tsx` before `button/index.ts`.
 */
export function fuzzyScore(path: string, query: string): number | null {
  const p = path.toLowerCase();
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (!q) return 0;
  const tieBreak = p.length / 1000;
  const inName = gaps(p.slice(p.lastIndexOf("/") + 1), q);
  if (inName !== null) return inName + tieBreak;
  const inPath = gaps(p, q);
  return inPath === null ? null : 100 + inPath + tieBreak;
}

export function QuickOpen({ open, onClose }: { open: boolean; onClose: () => void }) {
  const root = useStudio((s) => s.root);
  const revision = useStudio((s) => s.revision);
  const [files, setFiles] = useState<string[] | { error: string } | null>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (!open || !root) return;
    let cancelled = false;
    setQuery("");
    setIndex(0);
    indexFiles(root.path)
      .then((f) => !cancelled && setFiles(f))
      .catch((err) => !cancelled && setFiles({ error: errorMessage(err) }));
    return () => {
      cancelled = true;
    };
  }, [open, root, revision]);

  const results = useMemo(() => {
    if (!Array.isArray(files)) return [];
    return files
      .map((f) => ({ f, s: fuzzyScore(f, query) }))
      .filter((r): r is { f: string; s: number } => r.s !== null)
      .sort((a, b) => a.s - b.s)
      .slice(0, 50)
      .map((r) => r.f);
  }, [files, query]);

  const choose = (path: string | undefined) => {
    if (!path) return;
    onClose();
    void useStudio.getState().openFile(path);
  };

  return (
    <Dialog open={open} onClose={onClose} label="Go to file">
      <div className="quick-open">
        <input
          className="input"
          autoFocus
          aria-label="File name"
          placeholder="Go to file…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setIndex((i) => Math.min(results.length - 1, i + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setIndex((i) => Math.max(0, i - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              choose(results[index]);
            }
          }}
        />
        {files === null ? (
          <Spinner label="Indexing files" />
        ) : !Array.isArray(files) ? (
          <p className="callout callout--error">{files.error}</p>
        ) : (
          <ul className="quick-open__list" role="listbox" aria-label="Matching files">
            {results.map((f, i) => (
              <li key={f} role="option" aria-selected={i === index}>
                <button type="button" className="quick-open__item" onMouseEnter={() => setIndex(i)} onClick={() => choose(f)}>
                  <File size={13} strokeWidth={1.5} aria-hidden />
                  <span className="quick-open__name">{f.slice(f.lastIndexOf("/") + 1)}</span>
                  <span className="quick-open__dir">{f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : ""}</span>
                </button>
              </li>
            ))}
            {results.length === 0 && <li className="quick-open__none">No matching files.</li>}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
