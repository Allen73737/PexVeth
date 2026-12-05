import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Dialog } from "@pexveth/shared-ui";
import { readFileSync } from "node:fs";

// Read from disk: Vitest stubs CSS imports, including ?raw.
// Vitest runs from frontend/desktop.
const tokens = readFileSync("../design-system/src/tokens.css", "utf8");

/** Hex colour tokens declared in one theme block of tokens.css. */
function theme(selector: string): Record<string, string> {
  const start = tokens.indexOf(selector);
  const block = tokens.slice(start, tokens.indexOf("}", start));
  return Object.fromEntries([...block.matchAll(/--(pv-[\w-]+):\s*(#[0-9a-f]{6})\b/gi)].map((m) => [m[1]!, m[2]!.toLowerCase()]));
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const SURFACES = ["pv-bg", "pv-surface-1", "pv-surface-2", "pv-surface-3"];
const TEXT = ["pv-text", "pv-text-2", "pv-text-3", "pv-accent-fg", "pv-warning", "pv-danger"];

describe("colour contrast (WCAG AA, 4.5:1 for text)", () => {
  for (const [name, selector] of [
    ["dark", ':root[data-theme="dark"]'],
    ["light", ':root[data-theme="light"]'],
  ] as const) {
    it(`${name} theme: every text colour is readable on every surface`, () => {
      const t = theme(selector);
      const failures: string[] = [];
      for (const fg of TEXT) {
        for (const bg of SURFACES) {
          const ratio = contrast(t[fg]!, t[bg]!);
          if (!(ratio >= 4.5)) failures.push(`${fg} on ${bg}: ${ratio.toFixed(2)}`);
        }
      }
      expect(failures).toEqual([]);
      expect(contrast(t["pv-on-accent"]!, t["pv-accent"]!)).toBeGreaterThanOrEqual(4.5);
    });
  }

  it("keeps the brand colours", () => {
    const dark = theme(':root[data-theme="dark"]');
    expect(dark["pv-bg"]).toBe("#0b0b0b");
    expect(dark["pv-surface-2"]).toBe("#1a1d1a");
    expect(dark["pv-accent"]).toBe("#c5f36b");
    expect(theme(':root[data-theme="light"]')["pv-bg"]).toBe("#f5f5f0");
  });
});

function DialogHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} label="Test dialog">
        <input aria-label="First" />
        <button type="button" disabled>
          Disabled
        </button>
        <button type="button" onClick={() => setOpen(false)}>
          Last
        </button>
      </Dialog>
    </>
  );
}

describe("dialogs", () => {
  it("focus the first control, keep Tab inside, and return focus on close", () => {
    render(<DialogHarness />);
    const opener = screen.getByRole("button", { name: "Open" });
    opener.focus();
    fireEvent.click(opener);
    const first = screen.getByLabelText("First");
    const last = screen.getByRole("button", { name: "Last" });
    expect(document.activeElement).toBe(first);

    last.focus();
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});
