/**
 * HTTP contract between PexVeth clients and the backend.
 * docs/API_DOCUMENTATION.md must agree with this file.
 */
import { z } from "zod";

export const API_PATHS = {
  health: "/health",
} as const;

export const DEFAULT_BACKEND_PORT = 7410;

export const REQUEST_ID_HEADER = "x-request-id";
/** Accepted format for client-supplied request ids. */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export const ErrorCodeSchema = z.enum([
  "validation_failed",
  "unauthenticated",
  "forbidden",
  "not_found",
  "conflict",
  "payload_too_large",
  "rate_limited",
  "internal_error",
  "upstream_error",
  "unavailable",
  "upstream_timeout",
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ERROR_STATUS: Record<ErrorCode, number> = {
  validation_failed: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  payload_too_large: 413,
  rate_limited: 429,
  internal_error: 500,
  upstream_error: 502,
  unavailable: 503,
  upstream_timeout: 504,
};

export const ApiErrorEnvelopeSchema = z.object({
  error: z.object({
    code: ErrorCodeSchema,
    message: z.string(),
    requestId: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type ApiErrorEnvelope = z.infer<typeof ApiErrorEnvelopeSchema>;

export const HealthResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  service: z.literal("pexveth-backend"),
  version: z.string(),
  uptimeSeconds: z.number().nonnegative(),
  database: z.object({
    status: z.enum(["ok", "error"]),
    driver: z.enum(["pglite", "postgres"]),
    latencyMs: z.number().nonnegative().nullable(),
  }),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
