import type { FastifyInstance } from "fastify";
import {
  API_PATHS,
  CONVERSATION_SEARCH_MAX_LENGTH,
  ConversationReplyRequestSchema,
  CreateConversationRequestSchema,
  UpdateConversationRequestSchema,
  type ConversationListResponse,
} from "@pexveth/api-contracts";
import { createId } from "@pexveth/shared-utils";
import type { AuthService } from "../../auth/service";
import { AppError } from "../../core/errors";
import type { ChatRouter } from "../../providers/router";
import type { ConversationService } from "../../services/chat/service";
import type { ProjectService } from "../../services/project-management/service";
import { streamAgentToSse } from "../agent-stream";
import { streamChatToSse } from "../chat-stream";
import { assertRoutable } from "./ai";
import { authContext, parseBody, requireAuth } from "./auth";

type IdParams = { Params: { conversationId: string } };

export function registerConversationRoutes(
  app: FastifyInstance,
  deps: { auth: AuthService; conversations: ConversationService; router: ChatRouter; projects: ProjectService },
): void {
  const { conversations } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };

  app.get<{ Querystring: { q?: string; projectId?: string } }>(API_PATHS.conversations, guard, async (request): Promise<ConversationListResponse> => {
    const q = typeof request.query.q === "string" ? request.query.q : undefined;
    const projectId = typeof request.query.projectId === "string" && request.query.projectId ? request.query.projectId : undefined;
    if (q && q.length > CONVERSATION_SEARCH_MAX_LENGTH) {
      throw new AppError("validation_failed", `Search text must be ${CONVERSATION_SEARCH_MAX_LENGTH} characters or fewer`);
    }
    return { conversations: await conversations.list(authContext(request).userId, q, projectId) };
  });

  app.post(API_PATHS.conversations, guard, async (request, reply) => {
    const body = parseBody(CreateConversationRequestSchema, request.body ?? {});
    return reply.status(201).send({ conversation: await conversations.create(authContext(request).userId, body) });
  });

  app.get<IdParams>(API_PATHS.conversation, guard, async (request) =>
    conversations.get(authContext(request).userId, request.params.conversationId),
  );

  app.patch<IdParams>(API_PATHS.conversation, guard, async (request) => {
    const body = parseBody(UpdateConversationRequestSchema, request.body);
    return { conversation: await conversations.update(authContext(request).userId, request.params.conversationId, body) };
  });

  app.delete<IdParams>(API_PATHS.conversation, guard, async (request, reply) => {
    await conversations.remove(authContext(request).userId, request.params.conversationId);
    return reply.status(204).send();
  });

  app.post<IdParams>(API_PATHS.conversationReply, guard, async (request, reply) => {
    const ownerId = authContext(request).userId;
    const id = request.params.conversationId;
    const body = parseBody(ConversationReplyRequestSchema, request.body);
    await assertRoutable(deps.router, body);
    const route = {
      model: body.model,
      allowPaid: body.allowPaid,
      allowFallback: body.allowFallback,
      ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
    };
    const tools = { ownerId, conversations, projects: deps.projects };

    // Continue a reply that paused for tool approvals.
    if (body.toolDecisions) {
      const pending = await conversations.pendingApproval(ownerId, id);
      if (!pending) throw new AppError("conflict", "Nothing in this conversation is waiting for approval");
      const decisions = new Map(body.toolDecisions.map((d) => [d.id, d.approve]));
      const missing = pending.open.filter((c) => !decisions.has(c.id));
      if (missing.length) throw new AppError("validation_failed", `Decide on every waiting tool call (missing: ${missing.map((c) => c.id).join(", ")})`);
      const assistantMessageId = createId("message");
      await streamAgentToSse(request, reply, {
        router: deps.router,
        conversations,
        tools,
        conversationId: id,
        route,
        loadHistory: async () => (await conversations.buildHistory(pending.convo)).messages,
        firstAssistantId: assistantMessageId,
        first: { type: "saved", userMessageId: null, assistantMessageId },
        resume: { messageId: pending.messageId, open: pending.open, decisions },
      });
      return;
    }
    if (body.tools) {
      // A new message cannot start while an earlier reply still waits for a decision.
      if (await conversations.pendingApproval(ownerId, id)) {
        throw new AppError("conflict", "Approve or decline the waiting tool calls first");
      }
    }

    const { userMessageId, history, sources } = await conversations.prepareReply(ownerId, id, {
      content: body.content,
      modelRef: body.model,
      ...(body.regenerateFrom ? { regenerateFrom: body.regenerateFrom } : {}),
      ...(body.editFrom ? { editFrom: body.editFrom } : {}),
    });
    const assistantMessageId = createId("message");

    if (body.tools) {
      await streamAgentToSse(request, reply, {
        router: deps.router,
        conversations,
        tools,
        conversationId: id,
        route,
        loadHistory: async () => history,
        firstAssistantId: assistantMessageId,
        first: [{ type: "saved", userMessageId, assistantMessageId }, ...(sources.length ? [{ type: "context" as const, sources }] : [])],
      });
      return;
    }

    await streamChatToSse(
      request,
      reply,
      deps.router,
      {
        model: body.model,
        messages: history,
        allowPaid: body.allowPaid,
        allowFallback: body.allowFallback,
        ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
      },
      [{ type: "saved", userMessageId, assistantMessageId }, ...(sources.length ? [{ type: "context" as const, sources }] : [])],
      // Persist exactly what the user saw, including partial or failed answers, marked as such.
      (outcome) =>
        conversations.saveAssistant(id, assistantMessageId, {
          content: outcome.text,
          modelRef: outcome.modelRef,
          routedVia: outcome.trail,
          status: outcome.status,
          errorCode: outcome.errorCode,
          inputTokens: outcome.usage?.inputTokens ?? null,
          outputTokens: outcome.usage?.outputTokens ?? null,
          usageSource: outcome.usage?.source ?? null,
          latencyMs: outcome.latencyMs,
        }),
    );
  });
}
