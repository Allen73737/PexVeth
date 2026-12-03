import { ApiErrorEnvelopeSchema, REQUEST_ID_HEADER, type ErrorCode } from "@pexveth/api-contracts";
import { BACKEND_URL } from "./backend";

const DEFAULT_TIMEOUT_MS = 15_000;

/** A failed backend call. `message` comes from the server envelope and is safe to show. */
export class ApiError extends Error {
  override readonly name = "ApiError";
  constructor(
    readonly code: ErrorCode | "network_error" | "invalid_response",
    message: string,
    readonly status: number,
    readonly requestId: string | null = null,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  accessToken?: string | null;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Low-level JSON call to the backend. Returns `undefined` for 204. Never retries on its own. */
export async function apiRequest<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const headers: Record<string, string> = { accept: "application/json" };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.accessToken) headers.authorization = `Bearer ${opts.accessToken}`;

  let res: Response;
  try {
    res = await fetch(`${BACKEND_URL}${path}`, {
      method: opts.method ?? "GET",
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
    });
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    const timedOut = timeout.aborted;
    throw new ApiError(
      "network_error",
      timedOut ? "The PexVeth service did not respond in time." : "Cannot reach the PexVeth service. Check that it is running.",
      0,
    );
  }

  const requestId = res.headers.get(REQUEST_ID_HEADER);
  if (res.status === 204) return undefined as T;

  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    throw new ApiError("invalid_response", `Unexpected response from the service (HTTP ${res.status}).`, res.status, requestId);
  }

  if (!res.ok) {
    const envelope = ApiErrorEnvelopeSchema.safeParse(payload);
    if (envelope.success) {
      const { code, message, details } = envelope.data.error;
      throw new ApiError(code, message, res.status, envelope.data.error.requestId, details);
    }
    throw new ApiError("invalid_response", `Request failed (HTTP ${res.status}).`, res.status, requestId);
  }
  return payload as T;
}
