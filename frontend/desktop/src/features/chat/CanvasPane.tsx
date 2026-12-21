import { useState } from "react";
import { Check, Code2, Copy, Download, Eye, X } from "lucide-react";
import { IconButton } from "@pexveth/shared-ui";

export interface CanvasArtifact {
  lang: string;
  code: string;
}

/**
 * Side-by-side Live Canvas Studio for editing and previewing HTML, SVG, or code artifacts
 * outside narrow message bubbles. Previews run inside `<iframe sandbox="allow-scripts">`
 * (no `allow-same-origin`), so artifacts cannot touch PexVeth's origin or Tauri IPC.
 */
export function CanvasPane({ artifact, onClose }: { artifact: CanvasArtifact; onClose: () => void }) {
  const normalized = artifact.lang.trim().toLowerCase();
  const previewable = normalized === "html" || normalized === "htm" || normalized === "svg";
  const [tab, setTab] = useState<"preview" | "source">(previewable ? "preview" : "source");
  const [source, setSource] = useState(artifact.code);
  const [copied, setCopied] = useState(false);

  const srcDoc =
    normalized === "svg"
      ? `<!doctype html><html><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#121412;color:#f5f5f0">${source}</body></html>`
      : source;

  const copy = () => {
    void navigator.clipboard?.writeText(source).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  const download = () => {
    const ext = normalized === "svg" ? "svg" : normalized === "html" || normalized === "htm" ? "html" : normalized || "txt";
    const url = URL.createObjectURL(new Blob([source], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `pexveth-artifact.${ext}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <aside className="canvas" aria-label="Live Canvas">
      <header className="canvas__head">
        <strong>Canvas · {normalized || "code"}</strong>
        <div className="segmented" role="tablist" aria-label="Canvas view">
          {previewable && (
            <button type="button" role="tab" aria-selected={tab === "preview"} className="segmented__item" onClick={() => setTab("preview")}>
              <Eye size={13} /> Preview
            </button>
          )}
          <button type="button" role="tab" aria-selected={tab === "source"} className="segmented__item" onClick={() => setTab("source")}>
            <Code2 size={13} /> Source
          </button>
        </div>
        <span className="assistant__spacer" />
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
        {tab === "preview" && previewable ? (
          <iframe className="canvas__frame" sandbox="allow-scripts" srcDoc={srcDoc} title="Canvas preview" />
        ) : (
          <textarea className="canvas__editor pv-selectable" aria-label="Artifact source" value={source} onChange={(e) => setSource(e.target.value)} spellCheck={false} />
        )}
      </div>
    </aside>
  );
}
