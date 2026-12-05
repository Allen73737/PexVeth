/**
 * Text attachments for chat. Files are read in the app and sent as part of the message text, so
 * they are stored with the conversation like anything else you type. Binary files (images, PDFs,
 * archives) are refused rather than sent as unreadable bytes.
 */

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

export async function readAttachment(file: File, maxBytes = MAX_ATTACHMENT_BYTES): Promise<Attachment> {
  if (file.size > maxBytes) throw new Error(`${file.name} is larger than ${Math.round(maxBytes / 1024)} KB.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (looksBinary(bytes)) throw new Error(`${file.name} is not a text file. Only text and code files can be attached.`);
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
