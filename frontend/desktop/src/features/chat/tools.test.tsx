import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { StoredMessage } from "@pexveth/api-contracts";
import { toolCardsFor } from "./index";
import { argumentSummary, ToolCards, type ToolCardData } from "./ToolCards";

const msg = (over: Partial<StoredMessage>): StoredMessage => ({
  id: "m",
  role: "assistant",
  content: "",
  modelRef: null,
  status: "complete",
  toolCalls: null, images: null,
  toolCallId: null,
  toolName: null,
  errorCode: null,
  inputTokens: null,
  outputTokens: null,
  latencyMs: null,
  createdAt: "2026-12-04T00:00:00Z",
  ...over,
});

describe("tool cards from stored messages", () => {
  it("pairs each call with its result and marks waiting, declined and failed calls", () => {
    const assistant = msg({
      status: "awaiting_approval",
      toolCalls: [
        { id: "a", name: "calculate", arguments: '{"expression":"6*7"}', needsApproval: false },
        { id: "b", name: "fetch_url", arguments: '{"url":"https://example.com"}', needsApproval: true },
      ],
    });
    const results = new Map([["a", msg({ id: "r1", role: "tool", content: "6*7 = 42", toolCallId: "a", toolName: "calculate" })]]);
    expect(toolCardsFor(assistant, results).map((c) => [c.name, c.state, c.result])).toEqual([
      ["calculate", "done", "6*7 = 42"],
      ["fetch_url", "waiting", undefined],
    ]);

    const declined = new Map([["b", msg({ role: "tool", content: "The user declined this tool call.", toolCallId: "b" })]]);
    expect(toolCardsFor({ ...assistant, status: "complete" }, declined)[1]?.state).toBe("declined");
    const failed = new Map([["a", msg({ role: "tool", content: "Error: Division by zero", toolCallId: "a", errorCode: "tool_error" })]]);
    expect(toolCardsFor(assistant, failed)[0]?.state).toBe("error");
  });

  it("summarises arguments readably", () => {
    expect(argumentSummary('{"url":"https://example.com"}')).toBe("https://example.com");
    expect(argumentSummary('{"a":1,"b":"x"}')).toBe("a: 1 · b: x");
    expect(argumentSummary("not json")).toBe("not json");
  });
});

describe("approvals", () => {
  const calls: ToolCardData[] = [
    { id: "x", name: "fetch_url", arguments: '{"url":"https://a.example"}', needsApproval: true, state: "waiting" },
    { id: "y", name: "fetch_url", arguments: '{"url":"https://b.example"}', needsApproval: true, state: "waiting" },
  ];

  it("sends decisions once every waiting request has one", () => {
    const onDecide = vi.fn();
    render(<ToolCards calls={calls} onDecide={onDecide} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Approve" })[0]!);
    expect(onDecide).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    expect(onDecide).toHaveBeenCalledWith([
      { id: "x", approve: true },
      { id: "y", approve: false },
    ]);
  });

  it("cannot be decided while a reply is still streaming", () => {
    render(<ToolCards calls={calls.slice(0, 1)} onDecide={vi.fn()} busy />);
    expect((screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
