import type { FastifyInstance } from "fastify";
import { API_PATHS, CompareRequestSchema, type CompareStreamEvent } from "@pexveth/api-contracts";
import type { ChatMessage } from "@pexveth/shared-schemas";
import type { AuthService } from "../../auth/service";
import type { ChatRouter } from "../../providers/router";
import { openSse, runModelTurn, type SseChannel } from "../chat-stream";
import { assertRoutable } from "./ai";
import { parseBody, requireAuth } from "./auth";

/**
 * POST /v1/chat/compare: the same prompt to 2-4 explicitly chosen models at once, streamed as one
 * SSE response with every event tagged by its column. Nothing is stored; keeping an answer creates
 * a conversation (POST /v1/conversations with `seed`).
 */
export function registerCompareRoutes(app: FastifyInstance, deps: { auth: AuthService; router: ChatRouter }): void {
  app.post(API_PATHS.chatCompare, { preHandler: requireAuth(deps.auth) }, async (request, reply) => {
    const body = parseBody(CompareRequestSchema, request.body);
    // An explicit choice is consent for that model (D-002), so paid models are allowed here.
    for (const model of body.models) await assertRoutable(deps.router, { model, allowPaid: true, allowFallback: false });

    const channel = openSse(request, reply);
    const write = (event: CompareStreamEvent) => channel.write(event);
    const messages: ChatMessage[] = [
      ...(body.instructions?.trim() ? [{ role: "system" as const, content: body.instructions }] : []),
      { role: "user", content: body.prompt },
    ];

    try {
      await Promise.all(
        body.models.map(async (model, lane) => {
          // Each column gets its own view of the channel that tags events with the lane.
          const laneChannel: SseChannel = {
            signal: channel.signal,
            end: () => undefined,
            send: (event) => write({ type: "lane", lane, event }),
            write: () => undefined,
          };
          const turn = await runModelTurn(request, laneChannel, deps.router, {
            model,
            messages,
            allowPaid: true,
            allowFallback: false,
            ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
          });
          if (turn.status === "complete" && turn.usage) {
            laneChannel.send({ type: "done", finishReason: turn.finishReason ?? "stop", usage: turn.usage, latencyMs: turn.latencyMs });
          }
        }),
      );
      write({ type: "compare_done" });
    } finally {
      channel.end();
    }
  });
}
