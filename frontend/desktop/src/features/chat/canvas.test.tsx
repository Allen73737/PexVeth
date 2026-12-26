import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type * as Review from "../studio/review";

const answers: (string | Error)[] = [];
const asked: string[] = [];
vi.mock("../studio/review", async (orig) => ({
  ...(await orig<typeof Review>()),
  ask: vi.fn(async (_system: string, user: string) => {
    asked.push(user);
    const a = answers.shift()!;
    if (a instanceof Error) throw a;
    return a;
  }),
}));
const { CanvasPane, codeIn } = await import("./CanvasPane");
const { previewKind, previewPage } = await import("./preview-page");

beforeEach(() => void (answers.length = asked.length = 0));

/** Plays the page inside the frame: what it is given, and what it says back. */
async function inside(title: string) {
  const frame = await screen.findByTitle<HTMLIFrameElement>(title);
  const given: string[] = [];
  frame.contentWindow!.postMessage = ((m: { html: string }) => void given.push(m.html)) as never;
  const say = (data: object, source: unknown = frame.contentWindow) => act(() => void window.dispatchEvent(new MessageEvent("message", { data, source: source as Window })));
  say({ preview: "ready" });
  return { frame, given, say };
}

it("previews in a frame of its own, shows its errors, and lets it online only when allowed", async () => {
  render(<CanvasPane artifact={{ lang: "html", code: "<!doctype html><h1>One</h1>" }} onClose={vi.fn()} />);
  const { frame, given, say } = await inside("HTML preview");
  expect([frame.getAttribute("sandbox"), frame.getAttribute("src")]).toEqual(["allow-scripts", "http://127.0.0.1:7410/preview"]);
  expect(given[0]).toMatch(/^<!doctype html><script>[\s\S]*<\/script><h1>One<\/h1>$/);
  say({ preview: "error", message: "not from it" }, window);
  expect(screen.queryByText("not from it")).toBeNull();
  say({ preview: "blocked", address: "https://cdn.example/x.js" });
  fireEvent.click(screen.getByRole("button", { name: "Allow for this preview" }));
  expect((await inside("HTML preview")).frame.getAttribute("src")).toContain("?net=1");
});

it("changes what it shows on request, keeps every version, and fixes errors", async () => {
  const onClose = vi.fn();
  render(<CanvasPane artifact={{ lang: "html", code: "<h1>One</h1>" }} onClose={onClose} />);
  answers.push("Sure:\n```html\n<h1>Two</h1>\n```", "I can't.", "```html\n<h1>Three</h1>\n```");
  const wish = screen.getByLabelText("What to change");
  fireEvent.change(wish, { target: { value: "say two" } });
  fireEvent.click(screen.getByRole("button", { name: "Change" }));
  await screen.findByText("Version 2 of 2");
  expect(asked[0]).toContain("<h1>One</h1>");
  fireEvent.change(wish, { target: { value: "again" } });
  fireEvent.click(screen.getByRole("button", { name: "Change" }));
  expect((await screen.findByRole("alert")).textContent).toContain("didn't answer with code");
  const { say } = await inside("HTML preview");
  say({ preview: "error", message: "x is not defined" });
  fireEvent.click(screen.getByRole("button", { name: "Fix it" }));
  await screen.findByText("Version 3 of 3");
  expect(asked[2]).toMatch(/Two[\s\S]*x is not defined/);

  fireEvent.click(screen.getByRole("tab", { name: /Source/ }));
  const editor = screen.getByLabelText<HTMLTextAreaElement>("Artifact source");
  fireEvent.click(screen.getByRole("button", { name: "Earlier version" }));
  expect(editor.value).toBe("<h1>Two</h1>");
  fireEvent.change(editor, { target: { value: "<h1>Mine</h1>" } });
  fireEvent.click(screen.getByRole("tab", { name: /Preview/ }));
  await waitFor(async () => expect((await inside("HTML preview")).given[0]).toContain("Mine"));
  fireEvent.click(screen.getByRole("button", { name: "Close Canvas" }));
  expect(onClose).toHaveBeenCalledOnce();
});

it("builds pages that what a model wrote can't break out of", async () => {
  expect(["htm", "TSX", "md", "mermaid", "python"].map(previewKind)).toEqual(["html", "react", "markdown", "mermaid", null]);
  const component = await previewPage("react", 'export default () => <b title="</script><i>">{"</script>"}</b>');
  expect(component.match(/<\/script>/g)).toHaveLength(3); // The page's own.
  await expect(previewPage("react", "export default () => <b>")).rejects.toThrow();
  const diagram = await previewPage("mermaid", 'graph TD\n A["</script><b>"]');
  expect(diagram.match(/<\/script>/gi)).toHaveLength(3);
  expect(codeIn("Here:\n````md\na\n```js\nb\n```\nc\n````\nBye")).toBe("a\n```js\nb\n```\nc");
});
