import type { FastifyInstance } from "fastify";
import {
  API_PATHS,
  BranchConversationRequestSchema,
  COMPUTER_TOOL,
  CONVERSATION_SEARCH_MAX_LENGTH,
  ConversationReplyRequestSchema,
  RenameFolderRequestSchema,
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
import { MAX_PERSONAL_AGENT_STEPS, streamAgentToSse } from "../agent-stream";
import { CHAT_TOOLS } from "../../services/chat/tools";
import type { McpService } from "../../services/extensions/mcp/service";
import type { AgentService } from "../../services/agents/service";
import { openSse, runModelTurn, streamChatToSse } from "../chat-stream";
import { research } from "../../services/research/research";
import type { Search } from "../../services/research/search";
import type { MemoryService } from "../../services/memory/service";
import { assertRoutable } from "./ai";
import { authContext, parseBody, requireAuth } from "./auth";

type IdParams = { Params: { conversationId: string } };

export function registerConversationRoutes(
  app: FastifyInstance,
  deps: {
    auth: AuthService;
    conversations: ConversationService;
    router: ChatRouter;
    projects: ProjectService;
    memories?: MemoryService;
    mcp: McpService;
    agents: AgentService;
    search: Search;
    fetchPage?: (url: string) => Promise<string>;
  },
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

  app.post(API_PATHS.conversationFolders, guard, async (request, reply) => {
    const { from, to } = parseBody(RenameFolderRequestSchema, request.body);
    await conversations.renameFolder(authContext(request).userId, from, to);
    return reply.status(204).send();
  });

  app.get<IdParams>(API_PATHS.conversation, guard, async (request) =>
    conversations.get(authContext(request).userId, request.params.conversationId),
  );

  app.patch<IdParams>(API_PATHS.conversation, guard, async (request) => {
    const body = parseBody(UpdateConversationRequestSchema, request.body);
    return { conversation: await conversations.update(authContext(request).userId, request.params.conversationId, body) };
  });

  app.post<IdParams>(API_PATHS.conversationBranch, guard, async (request, reply) => {
    const body = parseBody(BranchConversationRequestSchema, request.body);
    const conversation = await conversations.branch(authContext(request).userId, request.params.conversationId, body.fromMessageId);
    return reply.status(201).send({ conversation });
  });

  app.delete<IdParams>(API_PATHS.conversation, guard, async (request, reply) => {
    await conversations.remove(authContext(request).userId, request.params.conversationId);
    return reply.status(204).send();
  });

  // Images ride in the request body, so replies accept more than the global limit.
  app.post<IdParams>(API_PATHS.conversationReply, { ...guard, bodyLimit: 32 * 1024 * 1024 }, async (request, reply) => {
    const ownerId = authContext(request).userId;
    const id = request.params.conversationId;
    const body = parseBody(ConversationReplyRequestSchema, request.body);
    const { agentId } = await conversations.requireConversation(ownerId, id);
    const agent = agentId ? await deps.agents.require(ownerId, agentId) : null;
    // A personal agent brings its own model and tools.
    if (agent) Object.assign(body, { model: agent.modelRef, tools: true, research: false });
    // Images in this message, or earlier in the chat, need a vision model. Checked before anything is
    // stored, so a refused message does not linger in the conversation.
    const needsVision = !!body.images?.length || (await conversations.hasImages(ownerId, id));
    await assertRoutable(deps.router, { ...body, ...(needsVision ? { requireCapability: "vision" as const } : {}) });
    const route = {
      model: body.model,
      allowPaid: body.allowPaid,
      allowFallback: body.allowFallback,
      ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
      ...(body.reasoningEffort !== undefined ? { reasoningEffort: body.reasoningEffort } : {}),
    };
    const tools = { ownerId, conversations, projects: deps.projects, search: deps.search };
    const steps = agent ? { maxSteps: MAX_PERSONAL_AGENT_STEPS } : {};
    /** Whether a model this reply may use reads images. */
    const sees = async () =>
      body.computer &&
      !!agent?.tools.includes("computer") &&
      (await deps.router.candidates({ ...route, allowFallback: false, requireCapability: "vision" }).then(() => true, () => false));
    const toolset = async () => (agent ? deps.agents.toolset(agent, { router: deps.router, allowPaid: body.allowPaid, computer: body.computer, sees: await sees() }) : [...CHAT_TOOLS, ...(await deps.mcp.chatTools(ownerId))]);

    // Continue a reply that paused for tool approvals.
    if (body.toolDecisions) {
      const pending = await conversations.pendingApproval(ownerId, id);
      if (!pending) throw new AppError("conflict", "Nothing in this conversation is waiting for approval");
      const decisions = new Map(body.toolDecisions.map((d) => [d.id, d]));
      const missing = pending.open.filter((c) => !decisions.has(c.id));
      if (missing.length) throw new AppError("validation_failed", `Decide on every waiting tool call (missing: ${missing.map((c) => c.id).join(", ")})`);
      const assistantMessageId = createId("message");
      // Only from the tool the desktop app runs itself.
      const pictures = pending.open.filter((c) => c.name === COMPUTER_TOOL).flatMap((c) => decisions.get(c.id)?.image ?? []);
      await streamAgentToSse(request, reply, {
        router: deps.router,
        conversations,
        tools,
        toolset: await toolset(),
        ...steps,
        conversationId: id,
        route: pictures.length ? { ...route, requireCapability: "vision" as const } : route,
        pictures,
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

    const { userMessageId, history: rawHistory, sources, hasImages } = await conversations.prepareReply(ownerId, id, {
      content: body.content,
      modelRef: body.model,
      ...(body.regenerateFrom ? { regenerateFrom: body.regenerateFrom } : {}),
      ...(body.editFrom ? { editFrom: body.editFrom } : {}),
      ...(body.images?.length ? { images: body.images } : {}),
    });
    const memoryBlock = body.useMemory && deps.memories ? await deps.memories.contextBlock(ownerId) : null;
    const history = memoryBlock ? [{ role: "system" as const, content: memoryBlock }, ...rawHistory] : rawHistory;
    const assistantMessageId = createId("message");
    const visionRoute = hasImages ? { ...route, requireCapability: "vision" as const } : route;

    if ((body.research || body.deepResearch || body.verify) && !body.tools) {
      const channel = openSse(request, reply);
      channel.send({ type: "saved", userMessageId, assistantMessageId });
      if (sources.length) channel.send({ type: "context", sources });
      let citations: { n: number; title: string; url: string }[] = [];
      let baseMessages = history;

      if (body.research || body.deepResearch) {
        const latest = [...history].reverse().find((m) => m.role === "user");
        const question = typeof latest?.content === "string" ? latest.content : (latest?.content.map((p) => (p.type === "text" ? p.text : "")).join(" ") ?? "");
        let found: Awaited<ReturnType<typeof research>> = { citations: [], context: null };
        try {
          found = await research(question, history.filter((m) => m.role === "user" || m.role === "assistant"), {
            router: deps.router,
            route: visionRoute,
            search: deps.search,
            signal: channel.signal,
            progress: (step) => channel.send({ type: "research", step }),
            deep: body.deepResearch,
            ...(deps.fetchPage ? { fetchPage: deps.fetchPage } : {}),
          });
        } catch (err) {
          if (!channel.signal.aborted) request.log.warn({ err }, "research failed");
        }
        citations = found.citations;
        if (citations.length) channel.send({ type: "citations", citations });
        else if (!channel.signal.aborted) channel.send({ type: "research", step: "Found nothing to read, so this answer is not from the web" });
        if (found.context) baseMessages = [found.context, ...history];
      }

      let finalMessages = baseMessages;
      let verifyTrace = "";
      if (body.verify && !channel.signal.aborted) {
        const silent = { signal: channel.signal, send: () => undefined, write: () => undefined, end: () => undefined };
        channel.send({ type: "research", step: "Verify: drafting initial answer" });
        const draftTurn = await runModelTurn(request, silent, deps.router, { ...visionRoute, messages: baseMessages });
        if (draftTurn.status === "complete" && draftTurn.text.trim() && !channel.signal.aborted) {
          channel.send({ type: "research", step: "Verify: running adversarial critique" });
          const lastUser = [...baseMessages].reverse().find((m) => m.role === "user");
          const promptText = typeof lastUser?.content === "string" ? lastUser.content : "";
          const critiqueTurn = await runModelTurn(request, silent, deps.router, {
            ...visionRoute,
            messages: [
              {
                role: "system",
                content:
                  "You are a strict adversarial reviewer. Inspect the draft answer for factual errors, subtle bugs, missing edge cases, flawed logic, weak assumptions, or unmet requirements. List only concrete issues and improvements. If everything is solid, say 'No major issues found.'",
              },
              { role: "user", content: `Question:\n${promptText}\n\nDraft answer:\n${draftTurn.text.slice(0, 16_000)}` },
            ],
          });
          if (critiqueTurn.status === "complete" && critiqueTurn.text.trim() && !channel.signal.aborted) {
            verifyTrace = `=== Initial Draft ===\n${draftTurn.text.trim()}\n\n=== Verification Critique ===\n${critiqueTurn.text.trim()}`;
            channel.send({ type: "reasoning", text: verifyTrace });
            channel.send({ type: "research", step: "Verify: writing refined answer" });
            finalMessages = [
              ...baseMessages,
              { role: "assistant", content: draftTurn.text.trim() },
              {
                role: "user",
                content: `Review your draft against this independent critique and deliver ONE final, corrected, polished answer directly (do not apologize or narrate the revision):\n\n${critiqueTurn.text.trim()}`,
              },
            ];
          }
        }
      }

      const outcome = await runModelTurn(request, channel, deps.router, { ...visionRoute, messages: finalMessages });
      if (outcome.status === "complete" && outcome.usage) channel.send({ type: "done", finishReason: outcome.finishReason ?? "stop", usage: outcome.usage, latencyMs: outcome.latencyMs });
      const combinedReasoning = [verifyTrace, outcome.reasoning].filter(Boolean).join("\n\n").trim();
      try {
        await conversations.saveAssistant(id, assistantMessageId, {
          content: outcome.text,
          reasoning: combinedReasoning || null,
          modelRef: outcome.modelRef,
          routedVia: outcome.trail,
          status: outcome.status,
          errorCode: outcome.errorCode,
          inputTokens: outcome.usage?.inputTokens ?? null,
          outputTokens: outcome.usage?.outputTokens ?? null,
          usageSource: outcome.usage?.source ?? null,
          latencyMs: outcome.latencyMs,
          citations: citations.length ? citations : null,
        });
      } finally {
        channel.end();
      }
      return;
    }

    if (body.tools) {
      await streamAgentToSse(request, reply, {
        router: deps.router,
        conversations,
        tools,
        toolset: await toolset(),
        ...steps,
        conversationId: id,
        route: visionRoute,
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
      { ...visionRoute, messages: history },
      [{ type: "saved", userMessageId, assistantMessageId }, ...(sources.length ? [{ type: "context" as const, sources }] : [])],
      // Persist exactly what the user saw, including partial or failed answers, marked as such.
      (outcome) =>
        conversations.saveAssistant(id, assistantMessageId, {
          content: outcome.text,
          reasoning: outcome.reasoning || null,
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
