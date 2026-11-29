import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Button, Dialog, IconButton, Kbd } from "./index";

describe("Button", () => {
  it("defaults to type=button so it never submits forms accidentally", () => {
    render(<Button>Save</Button>);
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("type", "button");
  });

  it("does not fire onClick when disabled", () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Go
      </Button>,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe("IconButton", () => {
  it("exposes its label as the accessible name", () => {
    render(<IconButton label="Close window">x</IconButton>);
    expect(screen.getByRole("button", { name: "Close window" })).toBeDefined();
  });
});

describe("Kbd", () => {
  it("splits shortcuts into keycaps", () => {
    const { container } = render(<Kbd keys="Ctrl+Shift+P" />);
    expect(container.querySelectorAll("kbd")).toHaveLength(3);
  });
});

describe("Dialog", () => {
  it("renders nothing when closed", () => {
    render(
      <Dialog open={false} onClose={() => {}} label="Test">
        body
      </Dialog>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes on Escape and on scrim click, but not on content click", () => {
    const onClose = vi.fn();
    render(
      <Dialog open onClose={onClose} label="Test">
        <p>body</p>
      </Dialog>,
    );
    fireEvent.mouseDown(screen.getByText("body"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(screen.getByRole("dialog").parentElement!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
