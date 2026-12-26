import { useEffect, useRef } from "react";
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
  type LanguageSupport,
} from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorSelection, EditorState, type Extension } from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { completeCode } from "./completion";
import { ghostText } from "./ghost";
import { intelligence } from "./intelligence";

/** Brand-aligned syntax colours: lime accent, warm neutrals, no blue/cyan/violet. */
const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword], color: "var(--pv-code-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--pv-code-string)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--pv-code-number)" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--pv-code-comment)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--pv-code-function)" },
  { tag: [t.typeName, t.className, t.namespace], color: "var(--pv-code-type)" },
  { tag: [t.propertyName, t.attributeName], color: "var(--pv-code-property)" },
  { tag: [t.tagName, t.heading], color: "var(--pv-code-keyword)", fontWeight: "600" },
  { tag: [t.meta, t.annotation, t.processingInstruction], color: "var(--pv-code-meta)" },
  { tag: t.invalid, color: "var(--pv-danger)" },
  { tag: t.link, textDecoration: "underline" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strong, fontWeight: "700" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--pv-bg)", color: "var(--pv-text-1)", fontSize: "13px" },
  ".cm-scroller": { fontFamily: "var(--pv-font-code)", lineHeight: "1.6" },
  ".cm-content": { caretColor: "var(--pv-accent)", padding: "8px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--pv-accent)", borderLeftWidth: "2px" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "var(--pv-code-selection) !important",
  },
  ".cm-gutters": { backgroundColor: "var(--pv-bg)", color: "var(--pv-text-3)", border: "none" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--pv-text-1)" },
  ".cm-activeLine": { backgroundColor: "var(--pv-code-active-line)" },
  ".cm-selectionMatch": { backgroundColor: "var(--pv-accent-subtle)" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "var(--pv-accent-subtle)", outline: "1px solid var(--pv-border-strong)" },
  ".cm-foldGutter .cm-gutterElement": { color: "var(--pv-text-3)" },
  ".cm-panels": { backgroundColor: "var(--pv-surface-2)", color: "var(--pv-text-1)", borderColor: "var(--pv-border)" },
  ".cm-panels input, .cm-panels button": { fontFamily: "var(--pv-font-ui)" },
  ".cm-searchMatch": { backgroundColor: "var(--pv-accent-subtle)", outline: "1px solid var(--pv-accent)" },
  ".cm-tooltip": { backgroundColor: "var(--pv-surface-3)", border: "1px solid var(--pv-border)", borderRadius: "6px" },
  ".cm-help": { maxWidth: "560px", maxHeight: "260px", overflow: "auto", padding: "6px 10px", whiteSpace: "pre-wrap", fontFamily: "var(--pv-font-code)", fontSize: "12px" },
  ".cm-diagnostic": { fontFamily: "var(--pv-font-ui)", borderLeftColor: "var(--pv-warning)" },
  ".cm-diagnostic-error": { borderLeftColor: "var(--pv-danger)" },
  ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy var(--pv-danger)" },
  ".cm-lintRange-warning": { backgroundImage: "none", textDecoration: "underline wavy var(--pv-warning)" },
  ".cm-lintRange-info": { backgroundImage: "none", textDecoration: "underline dotted var(--pv-text-3)" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--pv-accent-subtle)", color: "var(--pv-text-1)" },
});

type Loader = () => Promise<LanguageSupport>;
const LANGUAGES: [RegExp, Loader][] = [
  [/\.(m|c)?(j|t)sx?$/i, async () => (await import("@codemirror/lang-javascript")).javascript({ jsx: true, typescript: true })],
  [/\.py$/i, async () => (await import("@codemirror/lang-python")).python()],
  [/\.rs$/i, async () => (await import("@codemirror/lang-rust")).rust()],
  [/\.(json|jsonc)$/i, async () => (await import("@codemirror/lang-json")).json()],
  [/\.(css|scss|less)$/i, async () => (await import("@codemirror/lang-css")).css()],
  [/\.(html?|vue|svelte)$/i, async () => (await import("@codemirror/lang-html")).html()],
  [/\.(md|mdx|markdown)$/i, async () => (await import("@codemirror/lang-markdown")).markdown()],
  [/\.sql$/i, async () => (await import("@codemirror/lang-sql")).sql()],
  [/\.ya?ml$/i, async () => (await import("@codemirror/lang-yaml")).yaml()],
];

export function languageFor(path: string): Loader | null {
  return LANGUAGES.find(([re]) => re.test(path))?.[1] ?? null;
}

export interface EditorProps {
  path: string;
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  onSelectionChange?: (text: string) => void;
  /** 1-based line to reveal when the file opens (from search). */
  revealLine?: number | null;
}

/**
 * CodeMirror 6 editor. One instance per open file path; the parent keys it by path so undo
 * history stays with its file. External value changes (reload, assistant edits) replace the doc.
 */
export function Editor({ path, value, onChange, onSave, onSelectionChange, revealLine }: EditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const language = useRef(new Compartment());
  const callbacks = useRef({ onChange, onSave, onSelectionChange });
  callbacks.current = { onChange, onSave, onSelectionChange };

  useEffect(() => {
    const extensions: Extension[] = [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      foldGutter(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      syntaxHighlighting(highlight),
      bracketMatching(),
      closeBrackets(),
      autocompletion(),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      search({ top: true }),
      intelligence(path),
      ghostText((before, after, signal) => completeCode(path, before, after, signal)),
      keymap.of([
        { key: "Mod-s", preventDefault: true, run: () => (callbacks.current.onSave(), true) },
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        ...completionKeymap,
        indentWithTab,
      ]),
      theme,
      language.current.of([]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) callbacks.current.onChange(update.state.doc.toString());
        if (update.selectionSet || update.docChanged) {
          const sel = update.state.selection.main;
          callbacks.current.onSelectionChange?.(update.state.sliceDoc(sel.from, sel.to));
        }
      }),
    ];
    const v = new EditorView({ state: EditorState.create({ doc: value, extensions }), parent: host.current! });
    view.current = v;
    let cancelled = false;
    const load = languageFor(path);
    if (load) {
      void load().then((support) => {
        if (!cancelled) v.dispatch({ effects: language.current.reconfigure(support) });
      });
    }
    return () => {
      cancelled = true;
      v.destroy();
      view.current = null;
    };
    // The editor is created once per path; value changes are synced below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== value) {
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
    }
  }, [value]);

  useEffect(() => {
    const v = view.current;
    if (!v || !revealLine) return;
    const line = v.state.doc.line(Math.min(Math.max(1, revealLine), v.state.doc.lines));
    v.dispatch({ selection: EditorSelection.cursor(line.from), effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
    v.focus();
  }, [revealLine, path]);

  return <div ref={host} className="studio-editor__cm" />;
}
