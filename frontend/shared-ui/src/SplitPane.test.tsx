import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { SplitPane, clampSize } from "./index";

describe("SplitPane", () => {
  it("clamps sizes to the limits", () => {
    expect(clampSize(50, 100, 300)).toBe(100);
    expect(clampSize(999, 100, 300)).toBe(300);
    expect(clampSize(150.6, 100, 300)).toBe(151);
  });

  it("exposes an accessible separator with its current value", () => {
    render(
      <SplitPane side={<p>side</p>} size={240} onSizeChange={() => {}} min={180} max={400} label="Resize list">
        <p>main</p>
      </SplitPane>,
    );
    const sep = screen.getByRole("separator", { name: "Resize list" });
    expect(sep.getAttribute("aria-valuenow")).toBe("240");
    expect(sep.getAttribute("aria-valuemin")).toBe("180");
    expect(sep.getAttribute("aria-valuemax")).toBe("400");
  });

  it("resizes with arrows, Home and End, honouring placement", () => {
    const onSize = vi.fn();
    const { rerender } = render(
      <SplitPane side="s" size={240} onSizeChange={onSize} min={180} max={400} label="Resize">
        m
      </SplitPane>,
    );
    const sep = screen.getByRole("separator");
    fireEvent.keyDown(sep, { key: "ArrowRight" });
    fireEvent.keyDown(sep, { key: "ArrowLeft" });
    fireEvent.keyDown(sep, { key: "Home" });
    fireEvent.keyDown(sep, { key: "End" });
    expect(onSize.mock.calls.map((c) => c[0])).toEqual([256, 224, 180, 400]);

    onSize.mockClear();
    rerender(
      <SplitPane side="s" size={240} onSizeChange={onSize} placement="end" min={180} max={400} label="Resize">
        m
      </SplitPane>,
    );
    fireEvent.keyDown(screen.getByRole("separator"), { key: "ArrowLeft" });
    expect(onSize).toHaveBeenCalledWith(256);
  });

  it("hides the side panel and separator when collapsed", () => {
    render(
      <SplitPane side={<p>side</p>} size={240} onSizeChange={() => {}} label="Resize" collapsed>
        <p>main</p>
      </SplitPane>,
    );
    expect(screen.queryByText("side")).toBeNull();
    expect(screen.queryByRole("separator")).toBeNull();
    expect(screen.getByText("main")).toBeTruthy();
  });
});
