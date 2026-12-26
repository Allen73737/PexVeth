import { useEffect, useRef, useState } from "react";
import { API_PATHS } from "@pexveth/api-contracts";
import { Button, Spinner } from "@pexveth/shared-ui";
import { BACKEND_URL } from "../../services/backend";
import { Markdown } from "./Markdown";
import { previewPage, type PreviewKind } from "./preview-page";

const READY_MS = 8_000;

/** Runs a page, component, picture or diagram in isolation, offline unless the user allows otherwise. */
export function Preview({ kind, code, fit, onFix }: { kind: PreviewKind; code: string; fit?: boolean; onFix?: (error: string) => void }) {
  const [net, setNet] = useState(false);
  return kind === "markdown" ? (
    <div className="preview preview--text pv-selectable">
      <Markdown text={code} />
    </div>
  ) : (
    // A change starts it afresh, with nothing left over from before.
    <Frame key={`${net}:${code}`} kind={kind} code={code} net={net} onNet={() => setNet(true)} fit={fit} onFix={onFix} />
  );
}

function Frame({ kind, code, net, onNet, fit, onFix }: { kind: Exclude<PreviewKind, "markdown">; code: string; net: boolean; onNet: () => void; fit?: boolean; onFix?: (error: string) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [height, setHeight] = useState<number | null>(null);

  useEffect(() => {
    let gone = false;
    previewPage(kind, code)
      .then((page) => !gone && setHtml(page))
      .catch((err: unknown) => !gone && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      gone = true;
    };
  }, [kind, code]);

  useEffect(() => {
    if (html === null) return;
    const late = setTimeout(() => setError("The preview didn't start. Check that PexVeth's engine is running."), READY_MS);
    const hear = (e: MessageEvent) => {
      if (e.source === null || e.source !== frame.current?.contentWindow) return;
      const m = e.data as { preview?: string; message?: unknown; address?: unknown; height?: unknown } | null;
      if (m?.preview === "ready") {
        clearTimeout(late);
        // It has no origin to name; the frame was opened from the engine just above.
        frame.current.contentWindow!.postMessage({ html }, "*");
      } else if (m?.preview === "error") setError(String(m.message).slice(0, 1_000));
      else if (m?.preview === "blocked") setBlocked(String(m.address).slice(0, 200));
      else if (m?.preview === "height" && typeof m.height === "number") setHeight(Math.min(900, Math.max(80, m.height)));
    };
    window.addEventListener("message", hear);
    return () => {
      clearTimeout(late);
      window.removeEventListener("message", hear);
    };
  }, [html]);

  const drawn = kind === "svg" || kind === "mermaid";
  return (
    <div className="preview">
      {error && (
        <div className="preview__note" role="alert">
          <span>{error}</span>
          {onFix && (
            <Button size="sm" onClick={() => onFix(error)}>
              Fix it
            </Button>
          )}
        </div>
      )}
      {blocked && !net && (
        <div className="preview__note">
          <span>It wants something from the internet ({blocked}). Previews are offline unless you allow it.</span>
          <Button size="sm" onClick={onNet}>
            Allow for this preview
          </Button>
        </div>
      )}
      {html === null ? (
        !error && <Spinner label="Preparing the preview" />
      ) : (
        <iframe ref={frame} className="preview__frame" data-drawn={drawn || undefined} style={fit && drawn && height ? { height } : undefined} sandbox="allow-scripts" src={`${BACKEND_URL}${API_PATHS.preview}${net ? "?net=1" : ""}`} title={`${kind === "mermaid" ? "Diagram" : kind === "react" ? "Component" : kind.toUpperCase()} preview`} />
      )}
    </div>
  );
}
