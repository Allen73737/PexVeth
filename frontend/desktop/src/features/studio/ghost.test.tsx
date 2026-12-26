import { EditorState } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionActions } from "../../stores/session";
import { completeCode, isSecretFile, useCompletion } from "./completion";
import { CompletionMenu } from "./CompletionMenu";
import { ghostField, ghostText, wanted } from "./ghost";
import { useStudio } from "./store";

// jsdom has no layout, which CodeMirror measures.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

beforeEach(() => {
  vi.useFakeTimers();
  useCompletion.setState({ on: false, model: "pexveth-fast", error: null });
  useStudio.setState({ tabs: [] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function editor(doc: string, fetch: (b: string, a: string, s: AbortSignal) => Promise<string>, at = doc.length) {
  const view = new EditorView({ state: EditorState.create({ doc, selection: { anchor: at }, extensions: [ghostText(fetch)] }), parent: document.body });
  view.focus();
  vi.spyOn(view, "hasFocus", "get").mockReturnValue(true);
  const type = (text: string) => {
    const at = view.state.selection.main.head;
    view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: "input.type" });
  };
  const press = (key: string, init: KeyboardEventInit = {}) => runScopeHandlers(view, new KeyboardEvent("keydown", { key, ...init }), "editor");
  return { view, type, press, ghost: () => view.state.field(ghostField)?.text ?? null, text: () => view.state.doc.toString() };
}

describe("suggestions while typing", () => {
  it("asks after a pause, shows the answer outside the file, and Tab takes it", async () => {
    const fetch = vi.fn(async () => "1 + 2;");
    const e = editor("const a =", fetch);
    e.type(" ");
    await vi.advanceTimersByTimeAsync(200);
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(fetch).toHaveBeenCalledWith("const a = ", "", expect.any(AbortSignal));
    expect(e.view.dom.querySelector(".cm-ghost")?.textContent).toBe("1 + 2;");
    expect(e.text()).toBe("const a = ");
    // Typing along keeps the rest without asking again.
    e.type("1");
    expect(e.ghost()).toBe(" + 2;");
    expect(e.press("Tab")).toBe(true);
    expect(e.text()).toBe("const a = 1 + 2;");
    expect(e.ghost()).toBeNull();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("takes one word, dismisses, and leaves Tab alone when there is nothing", async () => {
    const e = editor("let x", async () => " = foo(bar)");
    expect(e.press("Tab")).toBe(false);
    e.type("y");
    await vi.advanceTimersByTimeAsync(400);
    e.press("ArrowRight", { ctrlKey: true });
    expect([e.text(), e.ghost()]).toEqual(["let xy =", " foo(bar)"]);
    expect(e.press("Escape")).toBe(true);
    expect(e.ghost()).toBeNull();
    expect(e.press("Escape")).toBe(false);
  });

  it("drops a late answer once the cursor moved or more was typed", async () => {
    const signals: AbortSignal[] = [];
    let answer = (_: string) => {};
    const e = editor("return ", (_b, _a, s) => new Promise((r) => (signals.push(s), (answer = r))));
    e.type("a");
    await vi.advanceTimersByTimeAsync(400);
    e.type("b");
    expect(signals[0]?.aborted).toBe(true);
    answer("late");
    await vi.advanceTimersByTimeAsync(10);
    expect(e.ghost()).toBeNull();
    expect(wanted(EditorState.create({ doc: "hello world", selection: { anchor: 3 } }))).toBe(false);
    expect(wanted(EditorState.create({ doc: "foo()", selection: { anchor: 4 } }))).toBe(true);
  });

  it("sends nothing until it is on, and never a file that holds keys", async () => {
    const request = vi.spyOn(sessionActions, "request").mockResolvedValue({ text: "x", model: null } as never);
    const go = (path: string) => completeCode(path, "a".repeat(10_000), "", new AbortController().signal);
    expect(await go("a.ts")).toBe("");
    useCompletion.setState({ on: true });
    for (const p of [".env", "app/.env.local", "C:\\x\\server.pem", "config/secrets.json", "id_rsa"]) expect([p, isSecretFile(p), await go(p)]).toEqual([p, true, ""]);
    expect(request).not.toHaveBeenCalled();
    const tab = (path: string, content: string) => ({ path, content, saved: content, binary: false, status: "ready" }) as never;
    useStudio.setState({ tabs: [tab("a.ts", "me"), tab("b.ts", "other"), tab("c.py", "python"), tab("secrets.ts", "KEY")] });
    expect(await go("a.ts")).toBe("x");
    const body = (request.mock.calls[0]![1] as { body: { prefix: string; context: unknown; allowPaid: boolean } }).body;
    expect(body.prefix).toHaveLength(6_000);
    expect(body.context).toEqual([{ path: "b.ts", text: "other" }]);
    expect(body.allowPaid).toBe(false);
  });

  it("is switched in the bar, which says where code goes and what went wrong", async () => {
    vi.useRealTimers();
    vi.spyOn(sessionActions, "request").mockResolvedValue({
      models: [{ ref: "ollama:qwen", provider: "ollama", providerName: "Ollama", locality: "local", providerModelId: "qwen", displayName: "Qwen Coder", capabilities: [], contextWindow: null, freeTier: true, pricing: null }],
    } as never);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CompletionMenu />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Suggestions off/ }));
    expect(screen.getByText(/go to the model's provider/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Suggest code while I type"));
    await screen.findByRole("option", { name: /Qwen Coder/ });
    fireEvent.change(screen.getByLabelText("Model"), { target: { value: "ollama:qwen" } });
    expect(screen.getByText(/Your code stays on this PC/)).toBeTruthy();
    expect(useCompletion.getState()).toMatchObject({ on: true, model: "ollama:qwen" });
    useCompletion.setState({ error: "Ollama is not running" });
    expect(await screen.findByText("Ollama is not running")).toBeTruthy();
    expect(screen.getByRole("button", { name: /not working/ })).toBeTruthy();
  });
});
