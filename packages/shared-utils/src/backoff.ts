export interface BackoffOptions {
  /** Delay for attempt 0, in ms. */
  baseMs: number;
  /** Upper bound for any single delay, in ms. */
  maxMs: number;
  /** Multiplier per attempt. Default 2. */
  factor?: number;
}

/**
 * Exponential backoff with "full jitter" (AWS architecture blog): the delay
 * is uniform in [0, min(maxMs, baseMs * factor^attempt)]. Full jitter avoids
 * synchronized retry storms across clients hitting the same provider.
 *
 * @param attempt zero-based retry attempt
 * @param random injectable RNG in [0, 1) for deterministic tests
 */
export function backoffDelay(
  attempt: number,
  { baseMs, maxMs, factor = 2 }: BackoffOptions,
  random: () => number = Math.random,
): number {
  if (!Number.isInteger(attempt) || attempt < 0) {
    throw new RangeError(`attempt must be a non-negative integer, got ${attempt}`);
  }
  if (baseMs <= 0 || maxMs < baseMs) {
    throw new RangeError("require 0 < baseMs <= maxMs");
  }
  const ceiling = Math.min(maxMs, baseMs * factor ** attempt);
  return Math.floor(random() * ceiling);
}

/**
 * Parse an HTTP `Retry-After` header (delta-seconds or HTTP-date) into ms.
 * Returns undefined when absent or unparseable.
 */
export function parseRetryAfter(value: string | null | undefined, now: number = Date.now()): number | undefined {
  if (value == null) return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed) * 1000);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - now);
}
