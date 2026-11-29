import { describe, expect, it } from "vitest";
import { ProviderError, classifyHttpStatus, isFallbackEligible, isRetryable } from "./errors";

describe("classifyHttpStatus", () => {
  it.each([
    [401, "authentication"],
    [403, "permission"],
    [404, "not_found"],
    [400, "invalid_request"],
    [422, "invalid_request"],
    [429, "rate_limited"],
    [500, "server_error"],
    [503, "overloaded"],
    [504, "timeout"],
  ] as const)("%i → %s", (status, kind) => {
    expect(classifyHttpStatus(status)).toBe(kind);
  });
});

describe("retry policy", () => {
  it("never retries permanent failures", () => {
    for (const kind of ["authentication", "permission", "invalid_request", "cancelled", "content_filtered"] as const) {
      expect(isRetryable(kind)).toBe(false);
    }
  });

  it("does not fall back on auth/permission/cancel (would hide a real problem)", () => {
    expect(isFallbackEligible("authentication")).toBe(false);
    expect(isFallbackEligible("permission")).toBe(false);
    expect(isFallbackEligible("cancelled")).toBe(false);
    expect(isFallbackEligible("rate_limited")).toBe(true);
    expect(isFallbackEligible("context_length")).toBe(true);
  });

  it("exposes policy on the error instance", () => {
    const err = new ProviderError("rate_limited", "slow down", { provider: "groq", status: 429, retryAfterMs: 2000 });
    expect(err.retryable).toBe(true);
    expect(err.fallbackEligible).toBe(true);
    expect(err.details.retryAfterMs).toBe(2000);
    expect(err).toBeInstanceOf(Error);
  });
});
