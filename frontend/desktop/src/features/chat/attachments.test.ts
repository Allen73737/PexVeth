import { describe, expect, it, vi } from "vitest";
import { sessionActions } from "../../stores/session";
import { composeMessage, MAX_ATTACHMENT_BYTES, readAttachment } from "./attachments";
import { fuzzyScore } from "../studio/QuickOpen";

describe("chat attachments", () => {
  it("reads text files and refuses binary or oversized ones", async () => {
    const ok = await readAttachment(new File(["const a = 1;\n"], "a.ts"));
    expect(ok).toEqual({ name: "a.ts", text: "const a = 1;\n" });
    await expect(readAttachment(new File([new Uint8Array([137, 80, 78, 71, 0, 0])], "logo.png"))).rejects.toThrow(/not a text file/);
    await expect(readAttachment(new File(["x".repeat(MAX_ATTACHMENT_BYTES + 1)], "big.txt"))).rejects.toThrow(/larger than/);
  });

  it("has the engine read documents, and marks one that was cut", async () => {
    const request = vi.spyOn(sessionActions, "request").mockResolvedValue({ text: "Pay in 30 days", truncated: true });
    const a = await readAttachment(new File([new Uint8Array([1, 0, 255])], "Contract.DOCX"));
    expect(request.mock.calls[0]?.[1]?.body).toMatchObject({ name: "Contract.DOCX", data: "AQD/" });
    expect(a.text).toMatch(/^Pay in 30 days\n\n\[The rest of this document was left out/);
    request.mockRestore();
  });

  it("puts each file in a labelled fence that its own backticks cannot close", () => {
    const msg = composeMessage("Review this", [{ name: "README.md", text: "Use ```bash\nls\n```\n" }]);
    expect(msg.startsWith("Attached file: README.md\n````markdown\n")).toBe(true);
    expect(msg).toContain("\n````\n\nReview this");
    expect(composeMessage("plain", [])).toBe("plain");
  });
});

describe("quick open matching", () => {
  it("prefers matches in the file name over the folder path", () => {
    const name = fuzzyScore("src/components/Button.tsx", "button")!;
    const folder = fuzzyScore("button/src/index.ts", "button")!;
    expect(name).toBeLessThan(folder);
    expect(fuzzyScore("src/main.rs", "xyz")).toBeNull();
  });
});
