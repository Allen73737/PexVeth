import type { FastifyBaseLogger } from "fastify";
import { createId } from "@pexveth/shared-utils";
import { MAX_PERSONAL_AGENT_STEPS, runAgentLoop } from "../../api/agent-stream";
import type { ChatRouter } from "../../providers/router";
import type { ConversationService } from "../chat/service";
import type { ProjectService } from "../project-management/service";
import type { Search } from "../research/search";
import type { AgentRow, AgentService } from "./service";

const TICK_MS = 60_000;
const RUN_TIMEOUT_MS = 10 * 60_000;

export interface RoutineDeps {
  agents: AgentService;
  conversations: ConversationService;
  projects: ProjectService;
  router: ChatRouter;
  search?: Search;
  log: FastifyBaseLogger;
}

/**
 * Runs agents' routines while the engine is up. Each run is a normal chat the user can open: the
 * same loop, the same stored record, and tools that need approval leave it waiting for the user.
 * Nobody is watching the cost of a background run, so it never uses paid models.
 */
export class RoutineRunner {
  private timer: NodeJS.Timeout | null = null;
  private readonly stopped = new AbortController();
  private running: Promise<void> | null = null;

  constructor(private readonly deps: RoutineDeps) {}

  start(): void {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.stopped.abort();
    await this.running;
  }

  /** Runs everything due, one at a time. A tick that arrives while one is working joins it. */
  tick(now = new Date()): Promise<void> {
    this.running ??= this.runDue(now)
      .catch((err: unknown) => this.deps.log.error({ err }, "agent routines failed"))
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async runDue(now: Date): Promise<void> {
    for (const agent of await this.deps.agents.claimDue(now)) {
      if (this.stopped.signal.aborted) return;
      try {
        await this.run(agent);
      } catch (err) {
        this.deps.log.error({ err, agentId: agent.id }, "agent routine failed");
      }
    }
  }

  private async run(agent: AgentRow): Promise<void> {
    const { agents, conversations, projects, router, log } = this.deps;
    const { ownerId, modelRef } = agent;
    const chat = await conversations.create(ownerId, { title: `${agent.name}: ${agent.routinePrompt}`.slice(0, 80), agentId: agent.id });
    const { history } = await conversations.prepareReply(ownerId, chat.id, { content: agent.routinePrompt!, modelRef });
    await runAgentLoop(
      { id: createId("request"), log },
      { send: () => {}, write: () => {}, end: () => {}, signal: AbortSignal.any([this.stopped.signal, AbortSignal.timeout(RUN_TIMEOUT_MS)]) },
      {
        router,
        conversations,
        tools: { ownerId, conversations, projects, ...(this.deps.search ? { search: this.deps.search } : {}) },
        toolset: await agents.toolset(agent, { router, allowPaid: false }),
        maxSteps: MAX_PERSONAL_AGENT_STEPS,
        conversationId: chat.id,
        // Naming a model counts as consent to its price; `chain` drops that, so a paid one is refused.
        route: { model: modelRef, ...(modelRef === "auto" ? {} : { chain: [modelRef] }), allowPaid: false, allowFallback: true },
        loadHistory: async () => history,
        firstAssistantId: createId("message"),
      },
    );
  }
}
