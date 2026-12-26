/** A browser of the agents' own (D-049), and showing a workflow what to do in it (D-050). */
import { z } from "zod";

/** What to act on: found again by its place in the page and what it says. */
export const BrowserTargetSchema = z.object({
  css: z.string().max(1_000).default(""),
  kind: z.enum(["link", "button", "field", "choice", "check", "text"]),
  name: z.string().max(200).default(""),
});
export type BrowserTarget = z.infer<typeof BrowserTargetSchema>;

export const BrowserActionSchema = z.discriminatedUnion("do", [
  z.object({ do: z.literal("open"), url: z.string().min(1).max(2_000) }),
  z.object({ do: z.literal("click"), target: BrowserTargetSchema }),
  z.object({ do: z.literal("type"), target: BrowserTargetSchema, text: z.string().max(20_000), enter: z.boolean().default(false) }),
  z.object({ do: z.literal("choose"), target: BrowserTargetSchema, option: z.string().max(500) }),
  /** The text of one part of the page, or of all of it, under a name later steps can use. */
  z.object({ do: z.literal("read"), as: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "Use small letters, digits and _"), target: BrowserTargetSchema.optional() }),
]);
export type BrowserAction = z.infer<typeof BrowserActionSchema>;
export const BROWSER_MAX_ACTIONS = 60;

export const BrowserStatusSchema = z.object({
  /** False on a shared server. */
  available: z.boolean(),
  /** The installed browser it uses, such as Microsoft Edge; null when none was found. */
  browser: z.string().nullable(),
  running: z.boolean(),
  url: z.string().nullable(),
  /** Sites agents may use until the window closes. */
  sites: z.array(z.string()),
  /** Showing it what to do: the steps so far. */
  recording: z.array(BrowserActionSchema).nullable(),
});
export type BrowserStatus = z.infer<typeof BrowserStatusSchema>;
export const OpenBrowserRequestSchema = z.object({ url: z.string().trim().max(2_000).default(""), record: z.boolean().default(false) });
