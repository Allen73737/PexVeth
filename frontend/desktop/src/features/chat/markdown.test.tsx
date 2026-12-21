import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Markdown } from "./Markdown";

describe("Markdown interactive previews", () => {
  it("renders a sandboxed iframe preview toggle for HTML and SVG code blocks", () => {
    render(<Markdown text={"```html\n<h1>Hello Preview</h1>\n```"} />);
    const btn = screen.getByRole("button", { name: "Preview" });
    fireEvent.click(btn);
    const frame = screen.getByTitle("HTML preview") as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("srcdoc")).toContain("<h1>Hello Preview</h1>");
    fireEvent.click(screen.getByRole("button", { name: "Code" }));
    expect(screen.queryByTitle("HTML preview")).toBeNull();
  });

  it("does not show preview toggle for non-web languages", () => {
    render(<Markdown text={"```ts\nconst x = 1;\n```"} />);
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
  });
});
