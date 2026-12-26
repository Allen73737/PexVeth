import { completionStatus } from "@codemirror/autocomplete";
import { Prec, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType, type ViewUpdate } from "@codemirror/view";

const PAUSE_MS = 350;

/** A suggestion shown after the cursor, in grey, that isn't part of the file until it is taken. */
interface Ghost {
  pos: number;
  text: string;
}
export const setGhost = StateEffect.define<Ghost | null>();

class GhostText extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  override eq(other: GhostText) {
    return other.text === this.text;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-ghost";
    // Announced once when it appears; the text itself is not in the file.
    el.setAttribute("aria-hidden", "true");
    el.textContent = this.text;
    return el;
  }
}

export const ghostField = StateField.define<Ghost | null>({
  create: () => null,
  update(ghost, tr) {
    for (const e of tr.effects) if (e.is(setGhost)) return e.value;
    if (!ghost) return null;
    if (tr.docChanged) {
      // Typing what is suggested keeps the rest; anything else takes it away.
      let typed: string | null = null;
      tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
        typed = typed === null && fromA === ghost.pos && toA === ghost.pos ? inserted.toString() : "\0";
      });
      const t = typed as string | null;
      return t && ghost.text.startsWith(t) && ghost.text.length > t.length ? { pos: ghost.pos + t.length, text: ghost.text.slice(t.length) } : null;
    }
    return tr.state.selection.main.empty && tr.state.selection.main.head === ghost.pos ? ghost : null;
  },
  provide: (f) =>
    EditorView.decorations.from(f, (g) => (g ? Decoration.set(Decoration.widget({ widget: new GhostText(g.text), side: 1 }).range(g.pos)) : Decoration.none)),
});

function take(view: EditorView, part: (text: string) => string): boolean {
  const ghost = view.state.field(ghostField, false);
  // The normal completion list is open: Tab and the arrows are for it.
  if (!ghost || completionStatus(view.state) === "active") return false;
  const insert = part(ghost.text);
  const rest = ghost.text.slice(insert.length);
  view.dispatch({
    changes: { from: ghost.pos, insert },
    selection: { anchor: ghost.pos + insert.length },
    effects: setGhost.of(rest ? { pos: ghost.pos + insert.length, text: rest } : null),
    userEvent: "input.complete",
    scrollIntoView: true,
  });
  return true;
}

/** Whether typing here deserves a suggestion: not in a selection, and not in the middle of a word. */
export function wanted(state: EditorState): boolean {
  const sel = state.selection.main;
  if (!sel.empty || state.selection.ranges.length > 1 || state.readOnly) return false;
  const line = state.doc.lineAt(sel.head);
  if (/^\w/.test(line.text.slice(sel.head - line.from))) return false;
  return state.doc.sliceString(Math.max(0, sel.head - 200), sel.head).trim().length > 2;
}

/**
 * Inline suggestions: a short pause in typing asks `fetch` what comes next, and Tab takes it
 * (Ctrl+Right takes a word, Escape dismisses). `fetch` returns "" for nothing.
 */
export function ghostText(fetch: (before: string, after: string, signal: AbortSignal) => Promise<string>): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      timer: ReturnType<typeof setTimeout> | undefined;
      running: AbortController | null = null;
      constructor(readonly view: EditorView) {}
      update(u: ViewUpdate) {
        const typed = u.docChanged && u.transactions.some((t) => t.isUserEvent("input.type") || t.isUserEvent("delete") || (t.isUserEvent("input") && !t.isUserEvent("input.complete") && !t.isUserEvent("input.paste")));
        if (u.docChanged || u.selectionSet) this.cancel();
        // Still showing the rest of the last one: nothing to ask.
        if (typed && !u.state.field(ghostField)) this.timer = setTimeout(() => void this.ask(), PAUSE_MS);
      }
      cancel() {
        clearTimeout(this.timer);
        this.running?.abort();
        this.running = null;
      }
      async ask() {
        const { state } = this.view;
        if (!wanted(state) || !this.view.hasFocus) return;
        const pos = state.selection.main.head;
        const abort = new AbortController();
        this.running = abort;
        const text = await fetch(state.doc.sliceString(0, pos), state.doc.sliceString(pos), abort.signal).catch(() => "");
        if (abort.signal.aborted || !text || completionStatus(this.view.state) === "active") return;
        this.running = null;
        this.view.dispatch({ effects: [setGhost.of({ pos, text }), EditorView.announce.of("Suggestion ready. Tab takes it.")] });
      }
      destroy() {
        this.cancel();
      }
    },
  );
  return [
    ghostField,
    plugin,
    Prec.highest(
      keymap.of([
        { key: "Tab", run: (v) => take(v, (t) => t) },
        { key: "Mod-ArrowRight", run: (v) => take(v, (t) => /^\s*(\w+|[^\w\s]+)/.exec(t)?.[0] ?? t) },
        { key: "Escape", run: (v) => (v.state.field(ghostField) ? (v.dispatch({ effects: setGhost.of(null) }), true) : false) },
      ]),
    ),
    EditorView.theme({ ".cm-ghost": { color: "var(--pv-text-3)", fontStyle: "italic", whiteSpace: "pre-wrap" } }),
  ];
}
