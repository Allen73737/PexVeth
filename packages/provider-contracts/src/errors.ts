/**
 * Failure taxonomy used by the router's retry, fallback and circuit-breaker logic.
 * Every adapter must map its native errors onto exactly one kind.
 */
export type ProviderErrorKind =
  | "authentication" // bad/expired key: permanent, do not retry, do not fall back silently
  | "permission" // key valid but not allowed this model/feature: permanent
  | "invalid_request" // our request is malformed or unsupported: permanent
  | "not_found" // model id unknown to provider: permanent for this model
  | "content_filtered" // provider refused content: permanent for this input
  | "context_length" // input too long for model: permanent for this model, fallback to larger ctx ok
  | "rate_limited" // transient, honor retryAfterMs
  | "quota_exhausted" // transient on a long horizon; cool the provider down
  | "overloaded" // 503/529-style capacity errors: transient
  | "server_error" // 5xx: transient
  | "timeout" // transient
  | "network" // DNS/TCP/TLS: transient
  | "cancelled" // caller aborted: never retry
  | "unknown";

const RETRYABLE: ReadonlySet<ProviderErrorKind> = new Set([
  "rate_limited",
  "overloaded",
  "server_error",
  "timeout",
  "network",
]);

/** Kinds where trying a *different* model/provider may succeed. */
const FALLBACK_ELIGIBLE: ReadonlySet<ProviderErrorKind> = new Set([
  ...RETRYABLE,
  "quota_exhausted",
  "not_found",
  "context_length",
]);

export class ProviderError extends Error {
  override readonly name = "ProviderError";
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
    readonly details: {
      provider: string;
      status?: number;
      retryAfterMs?: number;
      providerCode?: string;
      cause?: unknown;
    },
  ) {
    super(message, { cause: details.cause });
  }

  get retryable(): boolean {
    return RETRYABLE.has(this.kind);
  }

  get fallbackEligible(): boolean {
    return FALLBACK_ELIGIBLE.has(this.kind);
  }
}

export function isRetryable(kind: ProviderErrorKind): boolean {
  return RETRYABLE.has(kind);
}

export function isFallbackEligible(kind: ProviderErrorKind): boolean {
  return FALLBACK_ELIGIBLE.has(kind);
}

/** Default HTTP status → kind mapping. Adapters refine using provider error bodies. */
export function classifyHttpStatus(status: number): ProviderErrorKind {
  if (status === 401) return "authentication";
  if (status === 403) return "permission";
  if (status === 404) return "not_found";
  if (status === 408) return "timeout";
  if (status === 413) return "context_length";
  if (status === 429) return "rate_limited";
  if (status === 503 || status === 529) return "overloaded";
  if (status === 504) return "timeout";
  if (status >= 500) return "server_error";
  if (status >= 400) return "invalid_request";
  return "unknown";
}
