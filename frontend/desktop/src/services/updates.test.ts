import { describe, expect, it } from "vitest";
import type { StoredMessage } from "@pexveth/api-contracts";
import { visibleMessages } from "../features/chat";
import { checkForUpdates, compareVersions, parseVersion } from "./updates";

const json = (status: number, body?: unknown) => async () => new Response(body === undefined ? null : JSON.stringify(body), { status });

describe("versions", () => {
  it("orders releases by semver, with pre-releases before their release", () => {
    expect(compareVersions("0.2.0", "0.1.9")).toBeGreaterThan(0);
    expect(compareVersions("v1.10.0", "1.9.3")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.0.0-beta.2", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("1.0.0-beta.10", "1.0.0-beta.2")).toBeGreaterThan(0);
    expect(parseVersion("latest")).toBeNull();
  });
});

describe("update check", () => {
  it("reports a newer release with its page", async () => {
    const r = await checkForUpdates(
      "0.1.0",
      json(200, { tag_name: "v0.2.0", name: "PexVeth 0.2", body: "Faster", html_url: "https://github.com/Allen73737/PexVeth/releases/tag/v0.2.0" }) as typeof fetch,
    );
    expect(r).toMatchObject({ status: "update", latest: { version: "0.2.0", url: "https://github.com/Allen73737/PexVeth/releases/tag/v0.2.0" } });
  });

  it("says up to date, handles no releases, and never trusts a foreign link", async () => {
    expect((await checkForUpdates("0.2.0", json(200, { tag_name: "v0.2.0", html_url: "https://evil.example" }) as typeof fetch)).status).toBe("current");
    const foreign = await checkForUpdates("0.1.0", json(200, { tag_name: "v9.0.0", html_url: "https://evil.example/x" }) as typeof fetch);
    expect(foreign.status === "update" && foreign.latest.url).toBe("https://github.com/Allen73737/PexVeth/releases");
    expect((await checkForUpdates("0.1.0", json(404) as typeof fetch)).status).toBe("none");
    await expect(checkForUpdates("0.1.0", json(403) as typeof fetch)).rejects.toThrow(/rate limit/);
  });
});

describe("edit and resend", () => {
  const m = (id: string): StoredMessage => ({
    id,
    role: "user",
    toolCalls: null, images: null,
    toolCallId: null,
    toolName: null,
    content: id,
    modelRef: null,
    status: "complete",
    errorCode: null,
    inputTokens: null,
    outputTokens: null,
    latencyMs: null,
    createdAt: "2026-12-01T00:00:00Z",
  });
  it("hides the edited message and everything after it while the new answer streams", () => {
    const all = [m("a"), m("b"), m("c"), m("d")];
    expect(visibleMessages(all, "c").map((x) => x.id)).toEqual(["a", "b"]);
    expect(visibleMessages(all, undefined)).toBe(all);
    expect(visibleMessages(all, "missing")).toBe(all);
  });
});
