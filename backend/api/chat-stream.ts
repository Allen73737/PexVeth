import type { FastifyReply, FastifyRequest } from "fastify";
import { REQUEST_ID_HEADER, type ChatStreamEvent } from "@pexveth/api-contracts";
import { ProviderError } from "@pexveth/provider-contracts";
import type { TokenUsage } from "@pexveth/shared-schemas";
import type { ChatRouter, RouteRequest } from "../providers/router";

export const USER_FACING: Partial<Record<ProviderError["kind"], string>> = {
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
  reasoning: string;
  modelRef: string | null;
  trail: { model: string; reason: "selected" | "fallback"; error?: string }[];
  usage: TokenUsage | null;
  errorCode: string | null;
  latencyMs: number;
}

export interface SseChannel {
  send(event: ChatStreamEvent): void;
  /** Any JSON payload as one event (for streams with their own event types, e.g. comparisons). */
  write(payload: unknown): void;
  /** Aborted when the client disconnects. */
  signal: AbortSignal;
  end(): void;
}

/** Take over the response as a Server-Sent Events stream with keep-alives and disconnect detection. */
export function openSse(request: FastifyRequest, reply: FastifyReply): SseChannel {
  const abort = new AbortController();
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
  const keepAlive = setInterval(() => {
    if (!raw.writableEnded) raw.write(": keep-alive\n\n");
  }, 15_000);
  const write = (payload: unknown) => {
    if (!raw.writableEnded && !raw.destroyed) raw.write(`data: ${JSON.stringify(payload)}\n\n`);
  };
  return {
    send: write,
    write,
    signal: abort.signal,
    end: () => {
      clearInterval(keepAlive);
      if (!raw.writableEnded) raw.end();
    },
  };
}

/** What a turn needs from its request; background runs supply their own. */
export type TurnContext = Pick<FastifyRequest, "id" | "log">;

/** One tool call collected from a model turn. */
export type CollectedToolCall = { id: string; name: string; arguments: string };

export type TurnOutcome = StreamOutcome & { toolCalls: CollectedToolCall[]; finishReason: string | null };

/**
 * Run one routed model turn over an open SSE channel. Forwards route, retry and text events,
 * collects tool calls, and records what happened (including partial text on cancel or error).
 * The caller sends `done` and closes the channel.
 */
export async function runModelTurn(
  request: TurnContext,
  channel: SseChannel,
  router: ChatRouter,
  route: Omit<RouteRequest, "signal" | "requestId">,
): Promise<TurnOutcome> {
  const started = performance.now();
  const outcome: StreamOutcome = { status: "error", text: "", reasoning: "", modelRef: null, trail: [], usage: null, errorCode: null, latencyMs: 0 };
  const calls = new Map<number, CollectedToolCall>();
  let finishReason: string | null = null;
  try {
    for await (const event of router.stream({ ...route, requestId: request.id, signal: channel.signal })) {
      if (event.type === "route") {
        const previous = outcome.trail.at(-1);
        if (previous && !previous.error) previous.error = "failed";
        outcome.trail.push({ model: event.model, reason: event.reason });
        outcome.modelRef = event.model;
        outcome.text = "";
        outcome.reasoning = "";
        channel.send(event);
      } else if (event.type === "reasoning") {
        outcome.reasoning += event.text;
        channel.send(event);
      } else if (event.type === "delta") {
        outcome.text += event.text;
        channel.send(event);
      } else if (event.type === "tool_call") {
        const c = calls.get(event.index) ?? { id: "", name: "", arguments: "" };
        if (event.id) c.id = event.id;
        if (event.name) c.name += event.name;
        if (event.argumentsDelta) c.arguments += event.argumentsDelta;
        calls.set(event.index, c);
      } else if (event.type === "done") {
        outcome.usage = event.usage;
        outcome.status = "complete";
        finishReason = event.finishReason;
      } else if (event.type === "retry") {
        channel.send(event);
      }
    }
  } catch (err) {
    if (channel.signal.aborted) {
      outcome.status = "cancelled";
    } else {
      const pe = err instanceof ProviderError ? err : null;
      if (!pe) request.log.error({ err }, "chat stream failed");
      else request.log.warn({ kind: pe.kind, provider: pe.details.provider, status: pe.details.status }, "provider error");
      outcome.status = "error";
      outcome.errorCode = pe?.kind ?? "internal_error";
      const last = outcome.trail.at(-1);
      if (last) last.error = outcome.errorCode;
      channel.send({
        type: "error",
        code: outcome.errorCode,
        message: (pe && USER_FACING[pe.kind]) ?? pe?.message ?? "Something went wrong while generating a response.",
        retryable: pe?.retryable ?? false,
      });
    }
  }
  outcome.latencyMs = Math.round(performance.now() - started);
  // Providers occasionally omit ids; give each call a stable one so its result can be matched.
  const toolCalls = [...calls.entries()]
    .sort(([a], [b]) => a - b)
    .map(([i, c]) => ({ ...c, id: c.id || `call_${request.id}_${i}` }))
    .filter((c) => c.name);
  return { ...outcome, toolCalls, finishReason };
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
  first?: ChatStreamEvent | ChatStreamEvent[],
  /** Runs before the stream is closed, so a client that refetches on close sees the saved result. */
  beforeClose?: (outcome: StreamOutcome) => Promise<void>,
): Promise<StreamOutcome> {
  const channel = openSse(request, reply);
  for (const e of first === undefined ? [] : Array.isArray(first) ? first : [first]) channel.send(e);
  const outcome = await runModelTurn(request, channel, router, route);
  if (outcome.status === "complete" && outcome.usage) {
    channel.send({ type: "done", finishReason: outcome.finishReason ?? "stop", usage: outcome.usage, latencyMs: outcome.latencyMs });
  }
  try {
    if (beforeClose) await beforeClose(outcome);
  } catch (err) {
    request.log.error({ err }, "failed to finalise chat stream");
  } finally {
    channel.end();
  }
  return outcome;
}
