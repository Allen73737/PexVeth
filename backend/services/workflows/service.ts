import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, inArray, isNotNull, lte, sql } from "drizzle-orm";
import type { SaveWorkflowRequest, Workflow, WorkflowGraph, WorkflowNode, WorkflowRun, WorkflowStep } from "@pexveth/api-contracts";
import { createId } from "@pexveth/shared-utils";
import { AppError } from "../../core/errors";
import type { Vault } from "../../core/vault";
import type { Database } from "../../database/client";
import { workflowRuns, workflows } from "../../database/schema";
import type { ChatRouter } from "../../providers/router";
import type { ConversationService } from "../chat/service";
import type { ConnectionService } from "../connections/service";
import type { BrowserService } from "../browser/service";
import type { ImageService } from "../images/service";
import { bodyOf, checkGraph, edgesInto, isTrigger, order, triggerOf, triggerType } from "./graph";
import { itemsOf, runStep, sendLetter, StepError, type Letter, type StepDeps } from "./steps";
import { render } from "./template";

type Row = typeof workflows.$inferSelect;
type RunRow = typeof workflowRuns.$inferSelect;
type StoredHeader = { name: string; keep?: boolean; sealed?: string };

export const TICK_MS = 15_000;
const EMAIL_CHECK_MS = 5 * 60_000;
const MAX_OUTPUT_CHARS = 200_000;
const RUN_TIMEOUT_MS = 15 * 60_000;
/** A workflow can't start more often than this, so a webhook or a loop can't flood the PC. */
const MAX_RUNS_PER_MINUTE = 30;
const MAX_WORKFLOWS = 100;
const KEEP_RUNS = 200;

export interface WorkflowDeps {
  db: Database;
  vault: Vault;
  router: ChatRouter;
  conversations: ConversationService;
  connections: ConnectionService;
  images: ImageService;
  browser: BrowserService;
  fetchImpl?: typeof fetch;
  log: { warn: (o: object, m: string) => void; error: (o: object, m: string) => void };
  now?: () => Date;
}

const digest = (token: string) => createHash("sha256").update(`pexveth-hook:${token}`).digest("hex");

/** When a schedule next fires after `from`. Daily times are this PC's local time. */
export function nextRun(node: WorkflowNode, from: Date): Date | null {
  if (node.type !== "trigger.schedule") return null;
  const c = node.config;
  if (c.mode === "interval") return new Date(from.getTime() + c.minutes * 60_000);
  const [h, m] = c.time.split(":").map(Number) as [number, number];
  const next = new Date(from);
  next.setHours(h, m, 0, 0);
  if (next <= from) next.setDate(next.getDate() + 1);
  return next;
}

/** Shrinks a result too big to keep, so one huge page can't bloat every later step and the database. */
function cap(output: unknown): unknown {
  const text = JSON.stringify(output ?? null);
  if (text.length <= MAX_OUTPUT_CHARS) return output;
  return { truncated: true, preview: text.slice(0, MAX_OUTPUT_CHARS) };
}

/** Automations: save, start, run step by step, pause for approval or a timer, resume (D-032). */
export class WorkflowService {
  private timer: NodeJS.Timeout | null = null;
  private readonly stopped = new AbortController();
  private readonly active = new Map<string, Promise<void>>();
  private ticking: Promise<void> | null = null;

  constructor(
    private readonly deps: WorkflowDeps,
    /** Desktop only: steps call web addresses and send email as the PC's owner. */
    readonly available: boolean,
  ) {}

  private now() {
    return this.deps.now?.() ?? new Date();
  }

  private require() {
    if (!this.available) throw new AppError("forbidden", "Workflows run in the PexVeth desktop app.");
  }

  // ---------------------------------------------------------------- saving

  async list(ownerId: string): Promise<Workflow[]> {
    const rows = await this.deps.db.select().from(workflows).where(eq(workflows.ownerId, ownerId)).orderBy(desc(workflows.updatedAt));
    return Promise.all(rows.map((r) => this.toWorkflow(r)));
  }

  async get(ownerId: string, id: string): Promise<Workflow> {
    return this.toWorkflow(await this.row(ownerId, id));
  }

  async create(ownerId: string, input: SaveWorkflowRequest): Promise<Workflow> {
    this.require();
    const [{ n }] = (await this.deps.db.select({ n: sql<number>`count(*)` }).from(workflows).where(eq(workflows.ownerId, ownerId))) as [{ n: number }];
    if (Number(n) >= MAX_WORKFLOWS) throw new AppError("conflict", `You can have at most ${MAX_WORKFLOWS} workflows.`);
    const id = createId("workflow");
    const graph = this.sealHeaders(id, input.graph, null);
    const [row] = await this.deps.db
      .insert(workflows)
      .values({ id, ownerId, name: input.name, enabled: input.enabled, graph, ...(await this.triggerFields(ownerId, graph, input.enabled, null)) })
      .returning();
    return this.toWorkflow(row!);
  }

  async update(ownerId: string, id: string, input: SaveWorkflowRequest): Promise<Workflow> {
    this.require();
    const current = await this.row(ownerId, id);
    const graph = this.sealHeaders(id, input.graph, current.graph);
    const [row] = await this.deps.db
      .update(workflows)
      .set({ name: input.name, enabled: input.enabled, graph, updatedAt: this.now(), ...(await this.triggerFields(ownerId, graph, input.enabled, current)) })
      .where(and(eq(workflows.id, id), eq(workflows.ownerId, ownerId)))
      .returning();
    return this.toWorkflow(row!);
  }

  async remove(ownerId: string, id: string): Promise<void> {
    const gone = await this.deps.db.delete(workflows).where(and(eq(workflows.id, id), eq(workflows.ownerId, ownerId))).returning({ id: workflows.id });
    if (!gone.length) throw new AppError("not_found", "Workflow not found");
  }

  /** The secret address that starts a webhook workflow. A new one replaces the old when `renew` is set. */
  async hook(ownerId: string, id: string, renew: boolean): Promise<string> {
    this.require();
    const row = await this.row(ownerId, id);
    if (triggerType(row.graph) !== "webhook") throw new AppError("validation_failed", "This workflow doesn't start from a webhook.");
    const existing = !renew && row.hookSealed ? this.deps.vault.open(row.hookSealed, row.id) : null;
    if (existing) return existing;
    const token = randomBytes(24).toString("base64url");
    await this.deps.db.update(workflows).set({ hookDigest: digest(token), hookSealed: this.deps.vault.seal(token, row.id) }).where(eq(workflows.id, row.id));
    return token;
  }

  private async row(ownerId: string, id: string): Promise<Row> {
    const [row] = await this.deps.db
      .select()
      .from(workflows)
      .where(and(eq(workflows.id, id), eq(workflows.ownerId, ownerId)))
      .limit(1);
    if (!row) throw new AppError("not_found", "Workflow not found");
    return row;
  }

  /** Header values are sealed to this workflow. A header marked `keep` reuses the saved value of the same step and name. */
  private sealHeaders(id: string, graph: WorkflowGraph, previous: WorkflowGraph | null): WorkflowGraph {
    checkGraph(graph);
    const old = new Map<string, string>();
    for (const n of previous?.nodes ?? []) {
      if (n.type !== "http") continue;
      for (const h of n.config.headers as StoredHeader[]) if (h.sealed) old.set(`${n.id}\n${h.name.toLowerCase()}`, h.sealed);
    }
    return {
      ...graph,
      nodes: graph.nodes.map((n) => {
        if (n.type !== "http") return n;
        const headers = n.config.headers.map((h): StoredHeader => {
          if (h.value !== undefined && h.value !== "") return { name: h.name, keep: true, sealed: this.deps.vault.seal(h.value, id) };
          const kept = h.keep ? old.get(`${n.id}\n${h.name.toLowerCase()}`) : undefined;
          if (!kept) throw new AppError("validation_failed", `Enter a value for header ${h.name} in ${n.name}.`);
          return { name: h.name, keep: true, sealed: kept };
        });
        return { ...n, config: { ...n.config, headers } } as WorkflowNode;
      }),
    };
  }

  /** Schedule and email bookkeeping that follows from the trigger and whether the workflow is on. */
  private async triggerFields(ownerId: string, graph: WorkflowGraph, enabled: boolean, current: Row | null) {
    const t = triggerOf(graph);
    const changed = !current || JSON.stringify(triggerOf(current.graph)) !== JSON.stringify(t) || current.enabled !== enabled;
    const fields: Partial<typeof workflows.$inferInsert> = {};
    if (!changed) return fields;
    fields.nextRunAt = enabled ? nextRun(t, this.now()) : null;
    if (t.type === "trigger.email" && enabled) {
      // Only mail that arrives from now on starts it, not the whole inbox.
      const { client } = await this.deps.connections.mailbox(ownerId, t.config.account).catch((e: unknown) => {
        throw new AppError("validation_failed", e instanceof Error ? e.message : "Connect an email account first.");
      });
      const latest = await client.list({ limit: 1, days: 30 }).catch(() => []);
      fields.triggerState = { lastUid: latest[0]?.uid ?? 0, checkedAt: this.now().toISOString() };
    }
    if (t.type !== "trigger.webhook" && current?.hookDigest) {
      fields.hookDigest = null;
      fields.hookSealed = null;
    }
    return fields;
  }

  private async toWorkflow(row: Row): Promise<Workflow> {
    const [last] = await this.deps.db
      .select({ id: workflowRuns.id, status: workflowRuns.status, startedAt: workflowRuns.startedAt })
      .from(workflowRuns)
      .where(eq(workflowRuns.workflowId, row.id))
      .orderBy(desc(workflowRuns.startedAt))
      .limit(1);
    return {
      id: row.id,
      name: row.name,
      enabled: row.enabled,
      graph: publicGraph(row.graph),
      triggerType: triggerType(row.graph),
      nextRunAt: row.nextRunAt?.toISOString() ?? null,
      lastRun: last ? { id: last.id, status: last.status, startedAt: last.startedAt.toISOString() } : null,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  // ---------------------------------------------------------------- runs

  async runs(ownerId: string, workflowId: string): Promise<WorkflowRun[]> {
    await this.row(ownerId, workflowId);
    const rows = await this.deps.db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, workflowId)).orderBy(desc(workflowRuns.startedAt)).limit(50);
    return rows.map(toRun);
  }

  async run(ownerId: string, runId: string): Promise<WorkflowRun> {
    return toRun(await this.runRow(ownerId, runId));
  }

  /** Starts a run now. Returns as soon as it is recorded; the steps carry on in the background. */
  async start(ownerId: string, workflowId: string, trigger: WorkflowRun["trigger"], input: unknown): Promise<WorkflowRun> {
    this.require();
    const row = await this.row(ownerId, workflowId);
    return this.startRow(row, trigger, input);
  }

  /** From outside: the token alone identifies the workflow. A disabled workflow doesn't start. */
  async startFromHook(token: string, input: unknown): Promise<string> {
    this.require();
    const [row] = await this.deps.db.select().from(workflows).where(eq(workflows.hookDigest, digest(token))).limit(1);
    if (!row || triggerType(row.graph) !== "webhook") throw new AppError("not_found", "No workflow has this address.");
    if (!row.enabled) throw new AppError("conflict", "This workflow is turned off.");
    return (await this.startRow(row, "webhook", input)).id;
  }

  private async startRow(row: Row, trigger: WorkflowRun["trigger"], input: unknown): Promise<WorkflowRun> {
    const minuteAgo = new Date(this.now().getTime() - 60_000);
    const [{ n }] = (await this.deps.db
      .select({ n: sql<number>`count(*)` })
      .from(workflowRuns)
      .where(and(eq(workflowRuns.workflowId, row.id), gt(workflowRuns.startedAt, minuteAgo)))) as [{ n: number }];
    if (Number(n) >= MAX_RUNS_PER_MINUTE) throw new AppError("rate_limited", `${row.name} started ${MAX_RUNS_PER_MINUTE} times in the last minute. Try again shortly.`);
    const t = triggerOf(row.graph);
    const started = this.now();
    const [run] = await this.deps.db
      .insert(workflowRuns)
      .values({
        id: createId("workflowRun"),
        workflowId: row.id,
        ownerId: row.ownerId,
        status: "running",
        trigger,
        graph: row.graph,
        steps: [{ nodeId: t.id, status: "succeeded", output: cap(input ?? {}), startedAt: started.toISOString(), finishedAt: started.toISOString() }],
      })
      .returning();
    await this.prune(row.id);
    this.drive(run!.id, row.name);
    return toRun(run!);
  }

  /** Approve or refuse the step a run is waiting on. */
  async decide(ownerId: string, runId: string, approve: boolean): Promise<WorkflowRun> {
    const run = await this.runRow(ownerId, runId);
    const steps = [...run.steps];
    const i = steps.findIndex((s) => s.status === "waiting" && s.ask !== undefined);
    if (run.status !== "waiting" || i < 0) throw new AppError("conflict", "This run isn't waiting for an answer.");
    const step = steps[i]!;
    const at = this.now().toISOString();
    if (!approve) {
      steps[i] = { ...step, status: "failed", error: "You said no.", finishedAt: at };
      await this.save(run.id, { status: "cancelled", steps, error: "Stopped: you said no.", finishedAt: this.now() });
      return this.run(ownerId, runId);
    }
    // Claim the answer so a double click can't send an email twice.
    const claimed = await this.deps.db
      .update(workflowRuns)
      .set({ status: "running" })
      .where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, "waiting")))
      .returning({ id: workflowRuns.id });
    if (!claimed.length) throw new AppError("conflict", "This run was already answered.");
    const node = run.graph.nodes.find((n) => n.id === step.nodeId);
    try {
      const output = node?.type === "email.send" ? await sendLetter({ connections: this.deps.connections, ownerId }, step.output as Letter) : { approved: true };
      steps[i] = { nodeId: step.nodeId, status: "succeeded", output, startedAt: step.startedAt, finishedAt: at };
      await this.save(run.id, { steps });
    } catch (err) {
      steps[i] = { ...step, status: "failed", error: err instanceof Error ? err.message : "Failed", finishedAt: at };
      await this.save(run.id, { status: "failed", steps, error: steps[i]!.error!, finishedAt: this.now() });
      return this.run(ownerId, runId);
    }
    const [wf] = await this.deps.db.select({ name: workflows.name }).from(workflows).where(eq(workflows.id, run.workflowId)).limit(1);
    this.drive(run.id, wf?.name ?? "Workflow");
    return this.run(ownerId, runId);
  }

  async cancel(ownerId: string, runId: string): Promise<WorkflowRun> {
    const run = await this.runRow(ownerId, runId);
    if (run.status !== "running" && run.status !== "waiting") throw new AppError("conflict", "This run has already finished.");
    await this.save(run.id, { status: "cancelled", error: "Stopped by you.", finishedAt: this.now(), resumeAt: null });
    return this.run(ownerId, runId);
  }

  /** Waits for a run's steps to settle. For tests and shutdown. */
  async settle(runId: string): Promise<void> {
    await this.active.get(runId);
  }

  private async runRow(ownerId: string, runId: string): Promise<RunRow> {
    const [row] = await this.deps.db
      .select()
      .from(workflowRuns)
      .where(and(eq(workflowRuns.id, runId), eq(workflowRuns.ownerId, ownerId)))
      .limit(1);
    if (!row) throw new AppError("not_found", "Run not found");
    return row;
  }

  private save(id: string, set: Partial<typeof workflowRuns.$inferInsert>) {
    return this.deps.db.update(workflowRuns).set(set).where(eq(workflowRuns.id, id));
  }

  private async prune(workflowId: string) {
    const old = await this.deps.db
      .select({ id: workflowRuns.id })
      .from(workflowRuns)
      .where(eq(workflowRuns.workflowId, workflowId))
      .orderBy(desc(workflowRuns.startedAt))
      .offset(KEEP_RUNS);
    if (old.length) await this.deps.db.delete(workflowRuns).where(inArray(workflowRuns.id, old.map((o) => o.id)));
  }

  private drive(runId: string, name: string) {
    if (this.active.has(runId)) return;
    const p = this.advance(runId, name)
      .catch((err: unknown) => this.deps.log.error({ err, runId }, "workflow run failed"))
      .finally(() => this.active.delete(runId));
    this.active.set(runId, p);
  }

  /** Runs the steps not yet done, in order, until the end, a failure, or a pause. */
  private async advance(runId: string, name: string): Promise<void> {
    const [run] = await this.deps.db.select().from(workflowRuns).where(eq(workflowRuns.id, runId)).limit(1);
    if (!run || run.status !== "running") return;
    const graph = run.graph;
    const steps = new Map(run.steps.map((s) => [s.nodeId, s]));
    const list = () => graph.nodes.map((n) => steps.get(n.id)).filter((s): s is WorkflowStep => !!s);
    const signal = AbortSignal.any([this.stopped.signal, AbortSignal.timeout(RUN_TIMEOUT_MS)]);
    const deps: StepDeps = {
      db: this.deps.db,
      router: this.deps.router,
      conversations: this.deps.conversations,
      connections: this.deps.connections,
      images: this.deps.images,
      browser: this.deps.browser,
      fetchImpl: this.deps.fetchImpl ?? fetch,
      openHeader: (sealed) => this.deps.vault.open(sealed, run.workflowId),
      ownerId: run.ownerId,
      workflowName: name,
      signal,
      now: () => this.now(),
    };
    const sorted = order(graph);
    // Steps inside a repeat are run by it, not one by one here.
    const inside = new Map(graph.nodes.filter((n) => n.type === "each").flatMap((each) => [...bodyOf(graph, each)].map((id) => [id, each.id] as const)));
    const stillRunning = async () => {
      const [row] = await this.deps.db.select({ status: workflowRuns.status }).from(workflowRuns).where(eq(workflowRuns.id, runId)).limit(1);
      return row?.status === "running";
    };
    for (const node of sorted) {
      if (inside.has(node.id)) {
        // Only when its repeat didn't run it: skipped, or the list was empty.
        if (!steps.has(node.id)) steps.set(node.id, { nodeId: node.id, status: "skipped", startedAt: this.now().toISOString() });
        continue;
      }
      const done = steps.get(node.id);
      if (done && done.status !== "waiting") continue;
      // A cancelled run stops between steps.
      if (!(await stillRunning())) return;
      const at = this.now().toISOString();
      if (done?.status === "waiting") {
        // A timer that has run out: the wait step is done.
        steps.set(node.id, { ...done, status: "succeeded", output: { waitedUntil: run.resumeAt?.toISOString() ?? at }, finishedAt: at });
        await this.save(runId, { steps: list(), resumeAt: null });
        continue;
      }
      if (!isActive(node, graph, steps)) {
        steps.set(node.id, { nodeId: node.id, status: "skipped", startedAt: at, finishedAt: at });
        continue;
      }
      const ctx = context(graph, steps);
      try {
        if (node.type === "each") {
          const body = sorted.filter((n) => inside.get(n.id) === node.id);
          const output = await this.repeat(node, body, graph, steps, ctx, deps, stillRunning);
          if (!output) return; // cancelled part way
          steps.set(node.id, { nodeId: node.id, status: "succeeded", output: cap(output), startedAt: at, finishedAt: this.now().toISOString() });
          await this.save(runId, { steps: list() });
          continue;
        }
        const outcome = await runStep(node, ctx, deps);
        const end = this.now().toISOString();
        if (outcome.kind === "done") {
          steps.set(node.id, { nodeId: node.id, status: "succeeded", output: cap(outcome.output), startedAt: at, finishedAt: end });
          await this.save(runId, { steps: list() });
        } else if (outcome.kind === "ask") {
          steps.set(node.id, { nodeId: node.id, status: "waiting", ask: outcome.ask, output: outcome.pending, startedAt: at });
          await this.save(runId, { steps: list(), status: "waiting" });
          return;
        } else {
          steps.set(node.id, { nodeId: node.id, status: "waiting", startedAt: at });
          await this.save(runId, { steps: list(), status: "waiting", resumeAt: outcome.until });
          return;
        }
      } catch (err) {
        const message = err instanceof StepError ? err.message : signal.aborted ? "The run took longer than 15 minutes or PexVeth closed." : "Something went wrong in this step.";
        if (!(err instanceof StepError)) this.deps.log.warn({ err, runId, node: node.id }, "workflow step crashed");
        const output = (err as { output?: unknown }).output;
        steps.set(node.id, { nodeId: node.id, status: "failed", error: message, ...(output !== undefined ? { output: cap(output) } : {}), startedAt: at, finishedAt: this.now().toISOString() });
        await this.save(runId, { steps: list(), status: "failed", error: `${node.name}: ${message}`, finishedAt: this.now() });
        return;
      }
    }
    await this.save(runId, { steps: list(), status: "succeeded", finishedAt: this.now() });
  }

  /**
   * Runs a repeat's steps for every item, one item after another. Later steps get each item's last result.
   * The run's record keeps the latest round of the inner steps. Null if the run was stopped meanwhile.
   */
  private async repeat(
    each: WorkflowNode & { type: "each" },
    body: WorkflowNode[],
    graph: WorkflowGraph,
    steps: Map<string, WorkflowStep>,
    ctx: Record<string, unknown>,
    deps: StepDeps,
    stillRunning: () => Promise<boolean>,
  ): Promise<{ count: number; failed: number; results: unknown[] } | null> {
    const all = itemsOf(render(each.config.list, ctx));
    if (all.length > each.config.limit) throw new StepError(`The list has ${all.length} items, more than this step's limit of ${each.config.limit}.`);
    const results: unknown[] = [];
    let failed = 0;
    for (const [index, item] of all.entries()) {
      if (!(await stillRunning())) return null;
      deps.signal.throwIfAborted();
      const round = new Map(steps);
      for (const n of body) round.delete(n.id);
      const now = () => this.now().toISOString();
      // {{key.item}} is the item, {{key.index}} its place from 0.
      round.set(each.id, { nodeId: each.id, status: "succeeded", output: { item, index, count: all.length }, startedAt: now() });
      let last: unknown = null;
      let error: string | null = null;
      for (const n of body) {
        const at = now();
        if (error !== null || !isActive(n, graph, round)) {
          round.set(n.id, { nodeId: n.id, status: "skipped", startedAt: at, finishedAt: at });
          continue;
        }
        try {
          const outcome = await runStep(n, context(graph, round), deps);
          // Only an email can still ask here, and a repeat can't pause.
          if (outcome.kind !== "done") throw new StepError(`${n.name} would have to ask you first. Inside a repeat it can only send to addresses you allowed without asking.`);
          last = cap(outcome.output);
          round.set(n.id, { nodeId: n.id, status: "succeeded", output: last, startedAt: at, finishedAt: now() });
        } catch (err) {
          if (!(err instanceof StepError)) throw err;
          error = `${n.name}: ${err.message}`;
          round.set(n.id, { nodeId: n.id, status: "failed", error: err.message, startedAt: at, finishedAt: now() });
        }
      }
      for (const n of body) steps.set(n.id, round.get(n.id)!);
      if (error !== null) {
        failed++;
        if (!each.config.keepGoing) throw new StepError(`Item ${index + 1} of ${all.length}: ${error}`);
      }
      results.push(error === null ? last : { error, item });
    }
    return { count: all.length, failed, results };
  }

  // ---------------------------------------------------------------- background

  startBackground(): void {
    if (!this.available) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    // Runs left "running" by a crash or shutdown carry on from their last finished step.
    void this.deps.db
      .select({ id: workflowRuns.id, workflowId: workflowRuns.workflowId })
      .from(workflowRuns)
      .where(eq(workflowRuns.status, "running"))
      .then((rows) => rows.forEach((r) => this.drive(r.id, "Workflow")));
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.stopped.abort();
    await Promise.allSettled([...this.active.values(), this.ticking]);
  }

  /** Starts what is due: schedules, finished timers, and new email. */
  tick(): Promise<void> {
    this.ticking ??= this.due()
      .catch((err: unknown) => this.deps.log.error({ err }, "workflow tick failed"))
      .finally(() => {
        this.ticking = null;
      });
    return this.ticking;
  }

  private async due(): Promise<void> {
    const now = this.now();
    const scheduled = await this.deps.db
      .select()
      .from(workflows)
      .where(and(eq(workflows.enabled, true), isNotNull(workflows.nextRunAt), lte(workflows.nextRunAt, now)));
    for (const row of scheduled) {
      // Move the next time first, so a slow run or a crash can't start it twice.
      await this.deps.db.update(workflows).set({ nextRunAt: nextRun(triggerOf(row.graph), now) }).where(eq(workflows.id, row.id));
      await this.startRow(row, "schedule", { firedAt: now.toISOString() }).catch((err: unknown) => this.deps.log.warn({ err, workflowId: row.id }, "scheduled workflow didn't start"));
    }
    const timers = await this.deps.db
      .select({ id: workflowRuns.id, workflowId: workflowRuns.workflowId })
      .from(workflowRuns)
      .where(and(eq(workflowRuns.status, "waiting"), isNotNull(workflowRuns.resumeAt), lte(workflowRuns.resumeAt, now)));
    for (const t of timers) {
      const claimed = await this.deps.db
        .update(workflowRuns)
        .set({ status: "running" })
        .where(and(eq(workflowRuns.id, t.id), eq(workflowRuns.status, "waiting")))
        .returning({ id: workflowRuns.id });
      if (claimed.length) this.drive(t.id, "Workflow");
    }
    await this.checkEmail(now);
  }

  private async checkEmail(now: Date): Promise<void> {
    const rows = await this.deps.db.select().from(workflows).where(eq(workflows.enabled, true));
    for (const row of rows) {
      const t = triggerOf(row.graph);
      if (t.type !== "trigger.email") continue;
      const state = row.triggerState ?? {};
      if (state.checkedAt && now.getTime() - new Date(state.checkedAt).getTime() < EMAIL_CHECK_MS) continue;
      try {
        const { client } = await this.deps.connections.mailbox(row.ownerId, t.config.account);
        const recent = await client.list({ limit: 20, days: 3, ...(t.config.from ? { from: t.config.from } : {}) });
        const lastUid = state.lastUid ?? 0;
        const fresh = recent
          .filter((m) => m.uid > lastUid && (!t.config.subject || m.subject.toLowerCase().includes(t.config.subject.toLowerCase())))
          .sort((a, b) => a.uid - b.uid)
          .slice(0, 5);
        const newest = Math.max(lastUid, ...recent.map((m) => m.uid));
        await this.deps.db.update(workflows).set({ triggerState: { lastUid: newest, checkedAt: now.toISOString() } }).where(eq(workflows.id, row.id));
        for (const m of fresh) {
          const full = await client.read(m.uid);
          await this.startRow(row, "email", { uid: full.uid, from: full.from, to: full.to, subject: full.subject, date: full.date, text: full.text, attachments: full.attachments });
        }
      } catch (err) {
        await this.deps.db.update(workflows).set({ triggerState: { ...state, checkedAt: now.toISOString() } }).where(eq(workflows.id, row.id));
        this.deps.log.warn({ err, workflowId: row.id }, "workflow email check failed");
      }
    }
  }
}

/** A step runs if any step leading to it succeeded (on the matching branch, after a condition). */
function isActive(node: WorkflowNode, graph: WorkflowGraph, steps: Map<string, WorkflowStep>): boolean {
  if (isTrigger(node)) return true;
  return edgesInto(graph, node.id).some((e) => {
    const s = steps.get(e.from);
    if (s?.status !== "succeeded") return false;
    // A repeat's own two ways are both open once it has started or finished.
    if (!e.branch || e.branch === "each" || e.branch === "done") return true;
    return String((s.output as { result?: unknown } | undefined)?.result) === e.branch;
  });
}

/** What placeholders can see: `trigger` and every finished step by its key. */
function context(graph: WorkflowGraph, steps: Map<string, WorkflowStep>): Record<string, unknown> {
  const ctx: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const n of graph.nodes) {
    const s = steps.get(n.id);
    if (s?.status !== "succeeded") continue;
    ctx[isTrigger(n) ? "trigger" : n.key] = s.output;
  }
  return ctx;
}

/** Sealed header values never leave the engine. */
function publicGraph(graph: WorkflowGraph): WorkflowGraph {
  return {
    ...graph,
    nodes: graph.nodes.map((n) => (n.type === "http" ? ({ ...n, config: { ...n.config, headers: (n.config.headers as StoredHeader[]).map((h) => ({ name: h.name, keep: true })) } } as WorkflowNode) : n)),
  };
}

function toRun(r: RunRow): WorkflowRun {
  return {
    id: r.id,
    workflowId: r.workflowId,
    status: r.status,
    trigger: r.trigger,
    graph: publicGraph(r.graph),
    steps: r.steps,
    resumeAt: r.resumeAt?.toISOString() ?? null,
    error: r.error,
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
  };
}
