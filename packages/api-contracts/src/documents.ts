/** Reading text out of office files and PDFs (D-038). */
import { z } from "zod";

export const DOCUMENT_EXTENSIONS = ["pdf", "docx", "xlsx", "pptx", "odt", "ods", "odp", "epub"] as const;
export type DocumentExtension = (typeof DOCUMENT_EXTENSIONS)[number];
export const DOCUMENT_MAX_BYTES = 20 * 1024 * 1024;

export function documentExtension(name: string): DocumentExtension | null {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return (DOCUMENT_EXTENSIONS as readonly string[]).includes(ext) ? (ext as DocumentExtension) : null;
}

export const ExtractDocumentRequestSchema = z.object({
  name: z.string().min(1).max(300),
  /** The file as base64. */
  data: z.base64().max(Math.ceil(DOCUMENT_MAX_BYTES / 3) * 4),
  maxChars: z.number().int().min(1_000).max(2_000_000).default(150_000),
});
export const ExtractDocumentResponseSchema = z.object({ text: z.string(), /** True when the end was left out because of maxChars. */ truncated: z.boolean() });
