/**
 * Text attachments for chat. Files are read in the app and sent as part of the message text, so
 * they are stored with the conversation like anything else you type. The engine on this PC reads the
 * text out of PDFs and office files. Other binary files are refused rather than sent as unreadable bytes.
 */
import { API_PATHS, DOCUMENT_MAX_BYTES, ExtractDocumentResponseSchema, documentExtension } from "@pexveth/api-contracts";
import { sessionActions } from "../../stores/session";

export interface Attachment {
  name: string;
  text: string;
}

export const MAX_ATTACHMENT_BYTES = 200 * 1024;
/** Leaves room for the typed message under the 200,000-character request limit. */
export const MAX_ATTACHMENTS_CHARS = 150_000;

/** Extension → fence language. Anything else is still accepted if it decodes as text. */
const LANG: Record<string, string> = {
  ts: "ts", tsx: "tsx", js: "js", jsx: "jsx", mjs: "js", cjs: "js", py: "python", rs: "rust", go: "go", java: "java",
  kt: "kotlin", cs: "csharp", cpp: "cpp", c: "c", h: "c", rb: "ruby", php: "php", swift: "swift", sql: "sql", sh: "bash",
  ps1: "powershell", json: "json", yaml: "yaml", yml: "yaml", toml: "toml", md: "markdown", html: "html", css: "css", xml: "xml", csv: "csv",
};

export function looksBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 8000);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}

function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

async function readDocument(file: File, maxChars: number): Promise<Attachment> {
  if (file.size > DOCUMENT_MAX_BYTES) throw new Error(`${file.name} is larger than ${DOCUMENT_MAX_BYTES / 1024 / 1024} MB.`);
  const data = toBase64(new Uint8Array(await file.arrayBuffer()));
  const { text, truncated } = ExtractDocumentResponseSchema.parse(
    await sessionActions.request(API_PATHS.documentExtract, { method: "POST", body: { name: file.name, data, maxChars }, timeoutMs: 120_000 }),
  );
  // Said in the text itself, so neither the reader nor the model takes a part for the whole.
  return { name: file.name, text: truncated ? `${text}\n\n[The rest of this document was left out because it is too long.]` : text };
}

/** Room for the "left out" note after a document that was cut. */
const NOTE_CHARS = 100;

export async function readAttachment(file: File, maxBytes = MAX_ATTACHMENT_BYTES): Promise<Attachment> {
  if (documentExtension(file.name)) return readDocument(file, Math.min(maxBytes, MAX_ATTACHMENTS_CHARS) - NOTE_CHARS);
  if (file.size > maxBytes) throw new Error(`${file.name} is larger than ${Math.round(maxBytes / 1024)} KB.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (looksBinary(bytes)) throw new Error(`${file.name} is not a text file. You can attach text and code files, PDFs, and Word, Excel, PowerPoint, OpenDocument or EPUB files.`);
  return { name: file.name, text: new TextDecoder().decode(bytes) };
}

/** The message as sent: each attachment as a labelled fenced block, then the typed text. */
export function composeMessage(text: string, attachments: Attachment[]): string {
  if (attachments.length === 0) return text;
  const blocks = attachments.map((a) => {
    const ext = a.name.includes(".") ? a.name.slice(a.name.lastIndexOf(".") + 1).toLowerCase() : "";
    const longest = Math.max(2, ...(a.text.match(/`+/g) ?? []).map((m) => m.length));
    const fence = "`".repeat(longest + 1);
    return `Attached file: ${a.name}\n${fence}${LANG[ext] ?? ""}\n${a.text.replace(/\s+$/, "")}\n${fence}`;
  });
  return `${blocks.join("\n\n")}\n\n${text}`.trim();
}

export function attachmentsSize(attachments: Attachment[]): number {
  return attachments.reduce((n, a) => n + a.text.length, 0);
}
