/** Earlier steps' results by key, plus `trigger`. */
export type TemplateContext = Record<string, unknown>;

/** Follows a.b.c (and list indexes like items.0.name) through the results. Missing parts give undefined. */
export function lookup(ctx: TemplateContext, path: string): unknown {
  let value: unknown = ctx;
  for (const part of path.split(".")) {
    if (value === null || value === undefined) return undefined;
    if (typeof value === "string" && part === "length") return value.length;
    if (typeof value !== "object") return undefined;
    // Own properties only: {{x.constructor}} and the like give nothing.
    if (!Object.prototype.hasOwnProperty.call(value, part)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

const asText = (v: unknown): string => (v === undefined || v === null ? "" : typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v));

/**
 * Fills {{key.path}} from earlier steps. Values are put in as text, never run: a placeholder can't
 * add steps, call tools, or reach anything the step couldn't already.
 */
export function render(template: string, ctx: TemplateContext): string {
  return template.replace(/\{\{\s*([a-zA-Z_][\w]*(?:\.[\w-]+)*)\s*\}\}/g, (_, path: string) => asText(lookup(ctx, path)));
}

/** Keys a template refers to, for the editor's check that each one exists before the step. */
export function referencedKeys(template: string): string[] {
  return [...template.matchAll(/\{\{\s*([a-zA-Z_][\w]*)/g)].map((m) => m[1]!);
}
