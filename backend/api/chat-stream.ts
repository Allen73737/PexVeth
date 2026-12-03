import type { FastifyReply, FastifyRequest } from "fastify";
import { REQUEST_ID_HEADER, type ChatStreamEvent } from "@pexveth/api-contracts";
import { ProviderError } from "@pexveth/provider-contracts";
import type { TokenUsage } from "@pexveth/shared-schemas";
import type { ChatRouter, RouteRequest } from "../providers/router";

const USER_FACING: Partial<Record<ProviderError["kind"], string>> = {
  authentication: "The provider rejected PexVeth's credentials. An administrator needs to update the key.",
  permission: "This model is not available to PexVeth's provider account.",
  rate_limited: "The provider is rate limiting requests. Try again shortly.",
  quota_exhausted: "The provider's quota is used up. Try another model.",
  overloaded: "The provider is overloaded. Try again or choose another model.",
  timeout: "The provider took too long to respond.",
  context_length: "The conversation is too long for this model. Start a new chat or pick a model with a larger context.",
  content_filtered: "The provider declined to answer this request.",
};

export interface StreamOutcome {
  status: "complete" | "cancelled" | "error";
  text: string;
  modelRef: string | null;
  trail: { model: string; reason: "selected" | "fallback"; error?: string }[];
  usage: TokenUsage | null;
  errorCode: string | null;
  latencyMs: number;
}

/**
 * Runs a routed chat and writes it to the client as Server-Sent Events. Returns what happened,
 * including partial text on cancel or error, so callers can persist an honest record.
 */
export async function streamChatToSse(
  request: FastifyRequest,
  reply: FastifyReply,
  router: ChatRouter,
  route: Omit<RouteRequest, "signal" | "requestId">,
  first?: ChatStreamEvent,
  /** Runs before the stream is closed, so a client that refetches on close sees the saved result. */
  beforeClose?: (outcome: StreamOutcome) => Promise<void>,
): Promise<StreamOutcome> {
  const started = performance.now();
  const abort = new AbortController();
  const outcome: StreamOutcome = { status: "error", text: "", modelRef: null, trail: [], usage: null, errorCode: null, latencyMs: 0 };

  reply.hijack();
  const raw = reply.raw;
  raw.writeHead(200, {
    ...(reply.getHeaders() as Record<string, string>),
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
    [REQUEST_ID_HEADER]: request.id,
  });
  raw.on("close", () => {
    if (!raw.writableEnded) abort.abort();
  });
  const send = (event: ChatStreamEvent) => {
    if (!raw.writableEnded && !raw.destroyed) raw.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  const keepAlive = setInterval(() => {
    if (!raw.writableEnded) raw.write(": keep-alive\n\n");
  }, 15_000);

  if (first) send(first);
  try {
    for await (const event of router.stream({ ...route, requestId: request.id, signal: abort.signal })) {
      if (event.type === "route") {
        const previous = outcome.trail.at(-1);
        if (previous && !previous.error) previous.error = "failed";
        outcome.trail.push({ model: event.model, reason: event.reason });
        outcome.modelRef = event.model;
        send(event);
      } else if (event.type === "delta") {
        outcome.text += event.text;
        send(event);
      } else if (event.type === "done") {
        outcome.usage = event.usage;
        outcome.status = "complete";
        send({ type: "done", finishReason: event.finishReason, usage: event.usage, latencyMs: Math.round(performance.now() - started) });
      } else if (event.type === "retry") {
        send(event);
      }
      // "tool_call" cannot occur: in-app chat offers no tools (only the API gateway passes them through).
    }
  } catch (err) {
    if (abort.signal.aborted) {
      outcome.status = "cancelled";
    } else {
      const pe = err instanceof ProviderError ? err : null;
      if (!pe) request.log.error({ err }, "chat stream failed");
      else request.log.warn({ kind: pe.kind, provider: pe.details.provider, status: pe.details.status }, "provider error");
      outcome.status = "error";
      outcome.errorCode = pe?.kind ?? "internal_error";
      const last = outcome.trail.at(-1);
      if (last) last.error = outcome.errorCode;
      send({
        type: "error",
        code: outcome.errorCode,
        message: (pe && USER_FACING[pe.kind]) ?? pe?.message ?? "Something went wrong while generating a response.",
        retryable: pe?.retryable ?? false,
      });
    }
  } finally {
    clearInterval(keepAlive);
    outcome.latencyMs = Math.round(performance.now() - started);
    if (beforeClose) {
      try {
        await beforeClose(outcome);
      } catch (err) {
        request.log.error({ err }, "failed to finalise chat stream");
      }
    }
    if (!raw.writableEnded) raw.end();
  }
  return outcome;
}
