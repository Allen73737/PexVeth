import { ERROR_STATUS, type ApiErrorEnvelope, type ErrorCode } from "@pexveth/api-contracts";

/**
 * The only error type route and service code should throw deliberately.
 * `message` must be safe to show to end users. Put diagnostics in `cause` (logged, never sent).
 */
export class AppError extends Error {
  override readonly name = "AppError";
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.status = ERROR_STATUS[code];
  }
}

export function toEnvelope(code: ErrorCode, message: string, requestId: string, details?: Record<string, unknown>): ApiErrorEnvelope {
  return { error: { code, message, requestId, ...(details ? { details } : {}) } };
}
