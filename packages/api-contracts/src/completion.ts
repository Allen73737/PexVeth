/** Inline code completion in Studio (D-047). */
import { z } from "zod";

export const COMPLETE_PREFIX_MAX = 6_000;
export const COMPLETE_SUFFIX_MAX = 2_000;

export const CompleteCodeRequestSchema = z.object({
  /** The file's path in the project, which tells the model the language. */
  path: z.string().min(1).max(500),
  /** Text just before and just after the cursor. */
  prefix: z.string().max(COMPLETE_PREFIX_MAX),
  suffix: z.string().max(COMPLETE_SUFFIX_MAX),
  /** Parts of other open files that may help. */
  context: z.array(z.object({ path: z.string().max(500), text: z.string().max(2_000) })).max(3).default([]),
  /** A model, or "pexveth-fast" for the quickest free one. */
  model: z.string().min(1).max(300).default("pexveth-fast"),
  allowPaid: z.boolean().default(false),
});
export type CompleteCodeRequest = z.input<typeof CompleteCodeRequestSchema>;
/** An empty `text` means there is nothing worth adding. */
export const CompleteCodeResponseSchema = z.object({ text: z.string(), model: z.string().nullable() });
