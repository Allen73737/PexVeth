import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, ChevronLeft, ChevronRight, Code2, Copy, Download, Eye, Send, Square, X } from "lucide-react";
import { Button, IconButton } from "@pexveth/shared-ui";
import { ask } from "../studio/review";
import { Preview } from "./Preview";
import { previewKind } from "./preview-page";
import { useChat } from "./store";

export interface CanvasArtifact {
  lang: string;
  code: string;
}

const EXTENSIONS: Record<string, string> = { htm: "html", react: "tsx", markdown: "md", mermaid: "mmd", javascript: "js", typescript: "ts", python: "py", rust: "rs", bash: "sh", shell: "sh", text: "txt" };

const EDIT_PROMPT = `You change one file for the user. Answer with the complete new version in a single fenced code block and nothing else. Keep everything they didn't ask to change.
HTML must be one self-contained page: styles and scripts inside it, nothing loaded from the internet. A React component is a default export and may import only from "react"; style it with inline styles or a <style> element.`;

/** The code in an answer: from its first fence to its last, so fences inside the code survive. */
export function codeIn(answer: string): string {
  const m = /(`{3,})[^\n]*\n([\s\S]*)\n\1/.exec(answer);
  if (!m?.[2]?.trim()) throw new Error("The model didn't answer with code. Try again, or choose another model.");
  return m[2];
}

/** A page, component, diagram, text or code beside the chat: look at it, edit it, or say what to change. */
export function CanvasPane({ artifact, onClose }: { artifact: CanvasArtifact; onClose: () => void }) {
  const lang = artifact.lang.trim().toLowerCase();
  const kind = previewKind(lang);
  const [tab, setTab] = useState<"preview" | "source">(kind ? "preview" : "source");
  const [versions, setVersions] = useState([artifact.code]);
  const [at, setAt] = useState(0);
  const [copied, setCopied] = useState(false);
  const [wish, setWish] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const source = versions[at]!;

  const copy = () => {
    void navigator.clipboard?.writeText(source).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([source], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `pexveth-canvas.${EXTENSIONS[lang] ?? (/^[a-z0-9]{1,8}$/.test(lang) ? lang : "txt")}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const change = async (what: string) => {
    if (!what.trim() || busy) return;
    const mine = (abort.current = new AbortController());
    const { modelRef, allowPaid } = useChat.getState();
    setBusy(true);
    setError(null);
    try {
      const next = codeIn(await ask(EDIT_PROMPT, `The file (${lang || "text"}):\n\`\`\`\`\n${source}\n\`\`\`\`\n\nWhat to change: ${what.trim()}`, { model: modelRef, allowPaid, signal: mine.signal }));
      if (next.trim() === source.trim()) throw new Error("The model sent it back unchanged. Say it differently, or choose another model.");
      setVersions((v) => [...v, next]);
      setAt(versions.length);
      setWish("");
    } catch (err) {
      if (!mine.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="canvas" aria-label="Live Canvas">
      <header className="canvas__head">
        <strong>Canvas · {lang || "code"}</strong>
        <div className="segmented" role="tablist" aria-label="Canvas view">
          {kind && (
            <button type="button" role="tab" aria-selected={tab === "preview"} className="segmented__item" onClick={() => setTab("preview")}>
              <Eye size={13} /> Preview
            </button>
          )}
          <button type="button" role="tab" aria-selected={tab === "source"} className="segmented__item" onClick={() => setTab("source")}>
            <Code2 size={13} /> Source
          </button>
        </div>
        <span className="assistant__spacer" />
        {versions.length > 1 && (
          <span className="canvas__versions">
            <IconButton label="Earlier version" disabled={at === 0} onClick={() => setAt(at - 1)}>
              <ChevronLeft size={14} />
            </IconButton>
            <span aria-live="polite">
              Version {at + 1} of {versions.length}
            </span>
            <IconButton label="Later version" disabled={at === versions.length - 1} onClick={() => setAt(at + 1)}>
              <ChevronRight size={14} />
            </IconButton>
          </span>
        )}
        <IconButton label="Copy source" onClick={copy}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </IconButton>
        <IconButton label="Download artifact" onClick={download}>
          <Download size={14} />
        </IconButton>
        <IconButton label="Close Canvas" onClick={onClose}>
          <X size={15} />
        </IconButton>
      </header>
      <div className="canvas__body">
        {tab === "preview" && kind ? (
          <Preview kind={kind} code={source} onFix={busy ? undefined : (e) => void change(`It fails with this error, fix it: ${e}`)} />
        ) : (
          <textarea className="canvas__editor pv-selectable" aria-label="Artifact source" value={source} disabled={busy} onChange={(e) => setVersions(versions.map((v, i) => (i === at ? e.target.value : v)))} spellCheck={false} />
        )}
      </div>
      <form
        className="canvas__ask"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void change(wish);
        }}
      >
        {error && (
          <p className="auth__error" role="alert">
            {error}
          </p>
        )}
        <div className="canvas__ask-row">
          <input className="input" aria-label="What to change" placeholder={busy ? "Working on it…" : "Say what to change, e.g. make it dark"} value={wish} disabled={busy} onChange={(e) => setWish(e.target.value)} />
          {busy ? (
            <Button icon={<Square size={12} />} onClick={() => abort.current?.abort()}>
              Stop
            </Button>
          ) : (
            <Button type="submit" variant="primary" icon={<Send size={13} />} disabled={!wish.trim()}>
              Change
            </Button>
          )}
        </div>
      </form>
    </aside>
  );
}
