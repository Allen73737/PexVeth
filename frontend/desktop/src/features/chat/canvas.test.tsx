import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CanvasPane } from "./CanvasPane";

describe("CanvasPane", () => {
  it("switches between sandboxed Preview and live Source editing", () => {
    const onClose = vi.fn();
    render(<CanvasPane artifact={{ lang: "html", code: "<h1>Initial</h1>" }} onClose={onClose} />);
    const frame = screen.getByTitle("Canvas preview") as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("srcdoc")).toContain("<h1>Initial</h1>");

    fireEvent.click(screen.getByRole("tab", { name: /Source/i }));
    const editor = screen.getByLabelText("Artifact source") as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "<h1>Updated Live</h1>" } });

    fireEvent.click(screen.getByRole("tab", { name: /Preview/i }));
    expect((screen.getByTitle("Canvas preview") as HTMLIFrameElement).getAttribute("srcdoc")).toContain("<h1>Updated Live</h1>");

    fireEvent.click(screen.getByRole("button", { name: "Close Canvas" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
