/** One terminal screen (xterm.js), loaded only when a terminal is opened. */
import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";

export interface Screen {
  readonly cols: number;
  readonly rows: number;
  write(data: string): void;
  /** Shows the screen inside `parent`, filling it. Returns how to take it out again. */
  attach(parent: HTMLElement): () => void;
  dispose(): void;
}

export function createScreen(on: { onData(data: string): void; onResize(cols: number, rows: number): void }): Screen {
  const css = getComputedStyle(document.documentElement);
  const color = (name: string) => css.getPropertyValue(name).trim();
  const term = new Terminal({
    fontFamily: color("--pv-font-code") || "Consolas, monospace",
    fontSize: 14,
    cursorBlink: true,
    scrollback: 5_000,
    theme: { background: color("--pv-bg"), foreground: color("--pv-text"), cursor: color("--pv-accent-fg"), selectionBackground: color("--pv-active") },
    // Keeps the text readable whatever colours a program picks, in both themes.
    minimumContrastRatio: 4.5,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.onData(on.onData);
  term.onResize(({ cols, rows }) => on.onResize(cols, rows));
  term.attachCustomKeyEventHandler((e) => {
    if (!e.ctrlKey || e.altKey || e.type !== "keydown") return true;
    // As in Windows Terminal: Ctrl+C copies when text is selected, and Ctrl+V pastes.
    if (e.key === "c" && term.hasSelection()) {
      void navigator.clipboard.writeText(term.getSelection());
      term.clearSelection();
      e.preventDefault();
      return false;
    }
    // Left to the page: pasting, and hiding the panel.
    return e.key !== "v" && e.key !== "`";
  });
  const host = document.createElement("div");
  host.className = "terminal__screen";
  return {
    get cols() {
      return term.cols;
    },
    get rows() {
      return term.rows;
    },
    write: (data) => term.write(data),
    attach(parent) {
      parent.append(host);
      if (!term.element) term.open(host);
      const resize = new ResizeObserver(() => fit.fit());
      resize.observe(parent);
      fit.fit();
      term.focus();
      return () => {
        resize.disconnect();
        host.remove();
      };
    },
    dispose() {
      host.remove();
      term.dispose();
    },
  };
}
