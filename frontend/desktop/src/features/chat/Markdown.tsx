import { useState, type ReactNode } from "react";
import { Check, Code2, Copy, Eye, PanelRightOpen } from "lucide-react";
import { useChat } from "./store";

/**
 * Small Markdown subset for model output, rendered as React elements (never innerHTML), so model
 * text cannot inject markup or scripts. Supported: fenced code, inline code, **bold**, *italic*,
 * [links](https://…), headings, bullet and numbered lists, block quotes, paragraphs.
 */
export function Markdown({ text }: { text: string }) {
  return <div className="md">{parseBlocks(text)}</div>;
}

type Block =
  | { kind: "code"; lang: string; code: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "quote"; text: string }
  | { kind: "para"; text: string };

export function splitBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "para", text: para.join("\n") });
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const fence = /^\s*(```|~~~)\s*([\w+#.-]*)\s*$/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      i++;
      // An unterminated fence (still streaming) runs to the end of the text.
      while (i < lines.length && !new RegExp(`^\\s*${fence[1]}\\s*$`).test(lines[i] ?? "")) code.push(lines[i++] ?? "");
      blocks.push({ kind: "code", lang: fence[2] ?? "", code: code.join("\n") });
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", level: heading[1]?.length ?? 1, text: heading[2] ?? "" });
      continue;
    }
    const bullet = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      flush();
      const ordered = /\d/.test(bullet[1] ?? "");
      const items = [bullet[2] ?? ""];
      while (i + 1 < lines.length) {
        const next = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i + 1] ?? "");
        if (!next || /\d/.test(next[1] ?? "") !== ordered) break;
        items.push(next[2] ?? "");
        i++;
      }
      blocks.push({ kind: "list", ordered, items });
      continue;
    }
    if (/^>\s?/.test(line)) {
      flush();
      const quote = [line.replace(/^>\s?/, "")];
      while (i + 1 < lines.length && /^>\s?/.test(lines[i + 1] ?? "")) quote.push((lines[++i] ?? "").replace(/^>\s?/, ""));
      blocks.push({ kind: "quote", text: quote.join("\n") });
      continue;
    }
    if (line.trim() === "") flush();
    else para.push(line);
  }
  flush();
  return blocks;
}

function parseBlocks(text: string): ReactNode[] {
  return splitBlocks(text).map((b, i) => {
    switch (b.kind) {
      case "code":
        return <CodeBlock key={i} lang={b.lang} code={b.code} />;
      case "heading": {
        const Tag = (["h3", "h3", "h4", "h5"] as const)[b.level - 1] ?? "h5";
        return <Tag key={i}>{inline(b.text)}</Tag>;
      }
      case "list": {
        const Tag = b.ordered ? "ol" : "ul";
        return (
          <Tag key={i}>
            {b.items.map((item, j) => (
              <li key={j}>{inline(item)}</li>
            ))}
          </Tag>
        );
      }
      case "quote":
        return <blockquote key={i}>{inline(b.text)}</blockquote>;
      default:
        return <p key={i}>{inline(b.text)}</p>;
    }
  });
}

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[(?:\[\d{1,2}\]|[^\]\n]+)\]\(https?:\/\/[^\s)]+\))/g;

export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const m of text.matchAll(INLINE)) {
    const index = m.index ?? 0;
    if (index > last) out.push(text.slice(last, index));
    const token = m[0];
    if (m[1]) out.push(<code key={key++}>{token.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    else if (m[3]) out.push(<em key={key++}>{token.slice(1, -1)}</em>);
    else if (m[4]) {
      const [, label = "", href = ""] = /^\[(\[\d{1,2}\]|[^\]]+)\]\((.+)\)$/.exec(token) ?? [];
      out.push(
        <a key={key++} href={href} target="_blank" rel="noreferrer noopener">
          {label}
        </a>,
      );
    }
    last = index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const [preview, setPreview] = useState(false);
  const normalized = lang.trim().toLowerCase();
  const previewable = normalized === "html" || normalized === "htm" || normalized === "svg";
  const srcDoc =
    normalized === "svg"
      ? `<!doctype html><html><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#121412;color:#f5f5f0">${code}</body></html>`
      : code;

  const copy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div className="md-code">
      <div className="md-code__bar">
        <span>{lang || "text"}</span>
        <div className="md-code__actions">
          {previewable && (
            <button type="button" className="md-code__copy" onClick={() => setPreview((v) => !v)} aria-pressed={preview}>
              {preview ? <Code2 size={13} strokeWidth={1.75} /> : <Eye size={13} strokeWidth={1.75} />}
              {preview ? "Code" : "Preview"}
            </button>
          )}
          <button type="button" className="md-code__copy" onClick={() => useChat.getState().setCanvas({ lang: normalized || "text", code })} aria-label="Open in Canvas">
            <PanelRightOpen size={13} strokeWidth={1.75} />
            Canvas
          </button>
          <button type="button" className="md-code__copy" onClick={copy} aria-label="Copy code">
            {copied ? <Check size={13} strokeWidth={2} /> : <Copy size={13} strokeWidth={1.75} />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>
      {preview ? (
        <iframe className="md-code__preview" sandbox="allow-scripts" srcDoc={srcDoc} title={`${normalized.toUpperCase()} preview`} />
      ) : (
        <pre>
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
}
