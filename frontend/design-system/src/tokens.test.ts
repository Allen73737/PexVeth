import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { palette } from "./palette";

const css = readFileSync(fileURLToPath(new URL("./tokens.css", import.meta.url)), "utf8");

function themeBlock(theme: "dark" | "light"): string {
  const marker = theme === "dark" ? ':root[data-theme="dark"]' : ':root[data-theme="light"]';
  const start = css.indexOf(marker);
  return css.slice(start, css.indexOf("}", start));
}

function cssVar(block: string, name: string): string {
  const match = new RegExp(`--pv-${name}:\\s*(#[0-9a-f]{6})`, "i").exec(block);
  if (!match?.[1]) throw new Error(`--pv-${name} not found`);
  return match[1].toLowerCase();
}

/** WCAG 2.x relative luminance contrast ratio. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const mapping = {
  bg: "bg",
  surface1: "surface-1",
  surface2: "surface-2",
  surface3: "surface-3",
  border: "border",
  text: "text",
  text2: "text-2",
  text3: "text-3",
  accent: "accent",
  accentFg: "accent-fg",
  danger: "danger",
  warning: "warning",
} as const;

describe.each(["dark", "light"] as const)("%s theme", (theme) => {
  const block = themeBlock(theme);
  const p = palette[theme];

  it("TS palette mirrors tokens.css", () => {
    for (const [key, token] of Object.entries(mapping)) {
      expect(p[key as keyof typeof mapping], token).toBe(cssVar(block, token));
    }
  });

  it("meets WCAG contrast targets", () => {
    expect(contrast(p.text, p.bg)).toBeGreaterThanOrEqual(7); // AAA body text
    expect(contrast(p.text2, p.bg)).toBeGreaterThanOrEqual(4.5); // AA
    expect(contrast(p.text2, p.surface2)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(p.accentFg, p.bg)).toBeGreaterThanOrEqual(4.5); // accent used as text
    expect(contrast(p.danger, p.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(p.text3, p.bg)).toBeGreaterThanOrEqual(3); // muted/placeholder: AA large/UI
    expect(contrast("#0b0b0b", p.accent)).toBeGreaterThanOrEqual(7); // on-accent text
  });
});

describe.each(["dark", "light"] as const)("%s code colours", (theme) => {
  const block = themeBlock(theme);
  const bg = cssVar(block, "bg");
  const names = ["keyword", "string", "number", "comment", "function", "type", "property", "meta"];

  it("are readable on the editor background (WCAG AA)", () => {
    for (const name of names) expect(contrast(cssVar(block, `code-${name}`), bg), name).toBeGreaterThanOrEqual(4.5);
  });

  it("stay off the forbidden blue, cyan and violet hues", () => {
    for (const name of names) {
      const hex = cssVar(block, `code-${name}`);
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      if (max - min < 0.08) continue; // near-neutral greys have no meaningful hue
      const hue = max === r ? (((g - b) / (max - min)) % 6) * 60 : max === g ? ((b - r) / (max - min) + 2) * 60 : ((r - g) / (max - min) + 4) * 60;
      const h = (hue + 360) % 360;
      expect(h >= 170 && h <= 300, `${name} ${hex} hue ${h.toFixed(0)}`).toBe(false);
    }
  });
});
