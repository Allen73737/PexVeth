import type { FastifyInstance } from "fastify";
import { AgentInputSchema, API_PATHS, DraftAgentRequestSchema, UpdateAgentRequestSchema } from "@pexveth/api-contracts";
import { ProviderError } from "@pexveth/provider-contracts";
import type { AuthService } from "../../auth/service";
import { AppError } from "../../core/errors";
import type { ChatRouter } from "../../providers/router";
import { DRAFT_PROMPT, parseDraft, type AgentService } from "../../services/agents/service";
import { USER_FACING } from "../chat-stream";
import { assertRoutable } from "./ai";
import { authContext, parseBody, requireAuth } from "./auth";

type IdParams = { Params: { agentId: string } };
const DRAFT_TIMEOUT_MS = 90_000;

/** Personal agents (D-018). */
export function registerAgentRoutes(app: FastifyInstance, deps: { auth: AuthService; agents: AgentService; router: ChatRouter }): void {
  const { agents, router } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };

  app.get(API_PATHS.agents, guard, async (request) => ({ agents: await agents.list(authContext(request).userId) }));

  app.post(API_PATHS.agents, guard, async (request, reply) => {
    const body = parseBody(AgentInputSchema, request.body ?? {});
    return reply.status(201).send({ agent: await agents.create(authContext(request).userId, body) });
  });

  /** Turns an idea into an agent for the user to review. Nothing is saved. */
  app.post(API_PATHS.agentDraft, guard, async (request, reply) => {
    const { idea, current, model, allowPaid } = parseBody(DraftAgentRequestSchema, request.body);
    const route = { model, allowPaid, allowFallback: true };
    await assertRoutable(router, route);
    const gone = new AbortController();
    reply.raw.on("close", () => gone.abort());
    let text = "";
    try {
      const messages = [
        { role: "system" as const, content: DRAFT_PROMPT },
        { role: "user" as const, content: current ? `Here is an existing agent:\n${JSON.stringify(current)}\n\nChange it as the user asks, keep everything else as it is, and reply with the whole agent.\nThe user asks: ${idea}` : idea },
      ];
      const signal = AbortSignal.any([gone.signal, AbortSignal.timeout(DRAFT_TIMEOUT_MS)]);
      for await (const event of router.stream({ ...route, messages, requestId: request.id, signal })) {
        // A fallback model starts its answer again from nothing.
        if (event.type === "route") text = "";
        else if (event.type === "delta") text += event.text;
      }
    } catch (err) {
      if (err instanceof ProviderError) throw new AppError("upstream_error", USER_FACING[err.kind] ?? err.message);
      throw err;
    }
    const draft = parseDraft(text);
    if (!draft) throw new AppError("upstream_error", "The model's answer wasn't a usable agent. Try again, or pick another model in Chat.");
    return { draft };
  });

  app.patch<IdParams>(API_PATHS.agent, guard, async (request) => {
    const body = parseBody(UpdateAgentRequestSchema, request.body);
    return { agent: await agents.update(authContext(request).userId, request.params.agentId, body) };
  });

  app.delete<IdParams>(API_PATHS.agent, guard, async (request, reply) => {
    await agents.remove(authContext(request).userId, request.params.agentId);
    return reply.status(204).send();
  });

  app.get<IdParams>(API_PATHS.agentMemories, guard, async (request) => ({
    memories: await agents.memories(authContext(request).userId, request.params.agentId),
  }));

  app.delete<{ Params: { agentId: string; memoryId: string } }>(API_PATHS.agentMemory, guard, async (request, reply) => {
    await agents.forget(authContext(request).userId, request.params.agentId, request.params.memoryId);
    return reply.status(204).send();
  });

  app.get<IdParams>(API_PATHS.agentNotes, guard, async (request) => {
    const agent = await agents.require(authContext(request).userId, request.params.agentId);
    return { notes: await agents.desk.notes(agent.id) };
  });

  app.delete<{ Params: { agentId: string; noteId: string } }>(API_PATHS.agentNote, guard, async (request, reply) => {
    const agent = await agents.require(authContext(request).userId, request.params.agentId);
    await agents.desk.deleteNote(agent.id, request.params.noteId, agent.ownerId);
    return reply.status(204).send();
  });

  app.get(API_PATHS.agentReminders, guard, async (request) => ({ reminders: await agents.desk.reminders(authContext(request).userId) }));

  app.delete<{ Params: { reminderId: string } }>(API_PATHS.agentReminder, guard, async (request, reply) => {
    await agents.desk.deleteReminder(authContext(request).userId, request.params.reminderId);
    return reply.status(204).send();
  });
}
