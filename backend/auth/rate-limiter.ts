/**
 * Fixed-window attempt counter, in process memory. Adequate for a single backend instance;
 * a multi-instance deployment needs a shared store (tracked in docs/KNOWN_ISSUES.md).
 */
export class AttemptLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly maxAttempts: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Seconds until the key may try again, or 0 when it is not limited. */
  retryAfter(key: string): number {
    const entry = this.windows.get(key);
    if (!entry) return 0;
    const t = this.now();
    if (entry.resetAt <= t) {
      this.windows.delete(key);
      return 0;
    }
    return entry.count >= this.maxAttempts ? Math.ceil((entry.resetAt - t) / 1000) : 0;
  }

  recordFailure(key: string): void {
    const t = this.now();
    const entry = this.windows.get(key);
    if (!entry || entry.resetAt <= t) this.windows.set(key, { count: 1, resetAt: t + this.windowMs });
    else entry.count += 1;
    if (this.windows.size > 10_000) this.sweep(t);
  }

  reset(key: string): void {
    this.windows.delete(key);
  }

  private sweep(t: number): void {
    for (const [key, entry] of this.windows) if (entry.resetAt <= t) this.windows.delete(key);
  }
}
