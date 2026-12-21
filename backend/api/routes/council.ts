import type { FastifyInstance } from "fastify";
import { API_PATHS, CouncilRequestSchema, type CouncilStreamEvent } from "@pexveth/api-contracts";
import type { ChatMessage } from "@pexveth/shared-schemas";
import type { AuthService } from "../../auth/service";
import type { ChatRouter } from "../../providers/router";
import { openSse, runModelTurn, type SseChannel } from "../chat-stream";
import { assertRoutable } from "./ai";
import { parseBody, requireAuth } from "./auth";

const LABELS = ["A", "B", "C", "D"];

/**
 * POST /v1/chat/council: Mixture-of-Agents with optional anonymous peer review and synthesis.
 * Streams Stage 1 (drafts in parallel), Stage 2 (cross-critique in parallel), and Stage 3 (judge
 * synthesis) as one SSE response. Nothing is stored unless the user saves the synthesized answer.
 */
export function registerCouncilRoutes(app: FastifyInstance, deps: { auth: AuthService; router: ChatRouter }): void {
  app.post(API_PATHS.chatCouncil, { preHandler: requireAuth(deps.auth) }, async (request, reply) => {
    const started = performance.now();
    const body = parseBody(CouncilRequestSchema, request.body);
    for (const model of body.models) await assertRoutable(deps.router, { model, allowPaid: true, allowFallback: false });
    await assertRoutable(deps.router, { model: body.judgeModel, allowPaid: true, allowFallback: true });

    const channel = openSse(request, reply);
    const write = (event: CouncilStreamEvent) => channel.write(event);
    const baseSystem = body.instructions?.trim() ? [{ role: "system" as const, content: body.instructions.trim() }] : [];
    const temp = body.temperature !== undefined ? { temperature: body.temperature } : {};

    const makeChannel = (wrap: (event: Parameters<SseChannel["send"]>[0]) => CouncilStreamEvent): SseChannel => ({
      signal: channel.signal,
      end: () => undefined,
      send: (event) => write(wrap(event)),
      write: () => undefined,
    });

    try {
      // Round 1: Parallel independent drafts.
      write({ type: "stage", stage: "drafting" });
      const drafts = await Promise.all(
        body.models.map(async (model, lane) => {
          const laneCh = makeChannel((event) => ({ type: "draft", lane, model, event }));
          const messages: ChatMessage[] = [...baseSystem, { role: "user", content: body.prompt }];
          const turn = await runModelTurn(request, laneCh, deps.router, {
            model,
            messages,
            allowPaid: true,
            allowFallback: false,
            ...temp,
          });
          if (turn.status === "complete" && turn.usage) {
            laneCh.send({ type: "done", finishReason: turn.finishReason ?? "stop", usage: turn.usage, latencyMs: turn.latencyMs });
          }
          return { lane, model, label: LABELS[lane] ?? String(lane + 1), text: turn.text.trim(), ok: turn.status === "complete" && !!turn.text.trim() };
        }),
      );

      if (channel.signal.aborted) return;
      const validDrafts = drafts.filter((d) => d.ok);
      if (validDrafts.length === 0) {
        write({ type: "synthesis", model: body.judgeModel, event: { type: "error", code: "council_empty", message: "No council model produced an answer.", retryable: true } });
        return;
      }

      // Round 2: Anonymous peer review / cross-critique.
      let critiques: { lane: number; model: string; text: string; ok: boolean }[] = [];
      if (body.critique && validDrafts.length >= 2) {
        write({ type: "stage", stage: "critiquing" });
        critiques = await Promise.all(
          validDrafts.map(async (reviewer) => {
            const others = validDrafts
              .filter((d) => d.lane !== reviewer.lane)
              .map((d) => `--- Draft ${d.label} ---\n${d.text.slice(0, 12_000)}`)
              .join("\n\n");
            const laneCh = makeChannel((event) => ({ type: "critique", lane: reviewer.lane, model: reviewer.model, event }));
            const messages: ChatMessage[] = [
              {
                role: "system",
                content:
                  "You are an independent peer reviewer in a multi-model council. Compare the anonymized drafts strictly on factual accuracy, logic, edge cases, completeness, and clarity. Point out specific errors or omissions and highlight the strongest parts. Be concise and direct.",
              },
              { role: "user", content: `Question:\n${body.prompt}\n\n${others}` },
            ];
            const turn = await runModelTurn(request, laneCh, deps.router, {
              model: reviewer.model,
              messages,
              allowPaid: true,
              allowFallback: false,
            });
            if (turn.status === "complete" && turn.usage) {
              laneCh.send({ type: "done", finishReason: turn.finishReason ?? "stop", usage: turn.usage, latencyMs: turn.latencyMs });
            }
            return { lane: reviewer.lane, model: reviewer.model, text: turn.text.trim(), ok: turn.status === "complete" && !!turn.text.trim() };
          }),
        );
      }

      if (channel.signal.aborted) return;

      // Round 3: Synthesis judge produces the final superior answer.
      write({ type: "stage", stage: "synthesizing" });
      const draftBlock = validDrafts.map((d) => `=== Draft ${d.label} ===\n${d.text.slice(0, 16_000)}`).join("\n\n");
      const critiqueBlock = critiques
        .filter((c) => c.ok)
        .map((c, i) => `=== Review ${i + 1} ===\n${c.text.slice(0, 6_000)}`)
        .join("\n\n");

      const synthMessages: ChatMessage[] = [
        ...baseSystem,
        {
          role: "system",
          content:
            "You are the final synthesizer judge of a multi-model AI council. You have received independent drafts (and optionally peer critiques) answering the user's prompt. Produce the single best, most accurate, complete, and well-structured answer by combining the strongest insights and fixing every error identified in the reviews. Do NOT mention 'Draft A', 'Draft B', or the council process unless helpful—deliver the winning answer directly.",
        },
        {
          role: "user",
          content: `User prompt:\n${body.prompt}\n\n${draftBlock}${critiqueBlock ? `\n\nPeer critiques:\n${critiqueBlock}` : ""}`,
        },
      ];
      let resolvedJudge = body.judgeModel;
      const synthCh = makeChannel((event) => {
        if (event.type === "route") resolvedJudge = event.model;
        return { type: "synthesis", model: resolvedJudge, event };
      });
      const finalTurn = await runModelTurn(request, synthCh, deps.router, {
        model: body.judgeModel,
        messages: synthMessages,
        allowPaid: true,
        allowFallback: true,
        ...temp,
      });
      if (finalTurn.status === "complete" && finalTurn.usage) {
        synthCh.send({ type: "done", finishReason: finalTurn.finishReason ?? "stop", usage: finalTurn.usage, latencyMs: finalTurn.latencyMs });
      }
      write({ type: "council_done", judgeModel: finalTurn.modelRef ?? resolvedJudge, totalMs: Math.round(performance.now() - started) });
    } finally {
      channel.end();
    }
  });
}
