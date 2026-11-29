import { API_PATHS, DEFAULT_BACKEND_PORT, HealthResponseSchema, type HealthResponse } from "@pexveth/api-contracts";

export const BACKEND_URL: string = import.meta.env.VITE_BACKEND_URL ?? `http://127.0.0.1:${DEFAULT_BACKEND_PORT}`;

const HEALTH_TIMEOUT_MS = 4000;

/**
 * Fetch and validate backend health. A 503 still carries a valid (degraded)
 * body, so it is returned rather than thrown. Network errors, timeouts and
 * contract mismatches throw.
 */
export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  const timeout = AbortSignal.timeout(HEALTH_TIMEOUT_MS);
  const res = await fetch(`${BACKEND_URL}${API_PATHS.health}`, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok && res.status !== 503) throw new Error(`Backend health returned HTTP ${res.status}`);
  return HealthResponseSchema.parse(await res.json());
}
