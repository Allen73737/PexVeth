import { describe, expect, it } from "vitest";
import type { ConversationDetail } from "@pexveth/api-contracts";
import { conversationToMarkdown, exportFileName } from "./export";

const base = { toolCalls: null, images: null, toolCallId: null, toolName: null, modelRef: null, errorCode: null, inputTokens: null, outputTokens: null, latencyMs: null, createdAt: "2026-12-01T00:00:00Z" };

describe("chat export", () => {
  it("writes speakers, models and honest failure notes", () => {
    const detail: ConversationDetail = {
      conversation: { id: "cnv_1", title: "TLS basics", modelRef: null, pinned: false, projectId: null, createdAt: base.createdAt, updatedAt: base.createdAt, instructions: null },
      messages: [
        { ...base, id: "m1", role: "user", content: "What is TLS?", status: "complete" },
        { ...base, id: "m2", role: "assistant", content: "Transport security.", modelRef: "groq:llama", status: "complete" },
        { ...base, id: "m3", role: "assistant", content: "Partial", status: "cancelled" },
        { ...base, id: "m4", role: "assistant", content: "", status: "error", errorCode: "rate_limited" },
      ],
    };
    const md = conversationToMarkdown(detail);
    expect(md.startsWith("# TLS basics\n")).toBe(true);
    expect(md).toContain("## You\n\nWhat is TLS?");
    expect(md).toContain("## Assistant (groq:llama)\n\nTransport security.");
    expect(md).toContain("_Stopped before it finished._");
    expect(md).toContain("_The answer failed (rate_limited)._");
  });

  it("makes Windows-safe file names", () => {
    expect(exportFileName('Plan: "v2" / launch?')).toBe("Plan v2  launch.md".replace("  ", " "));
    expect(exportFileName("   ")).toBe("chat.md");
  });
});
