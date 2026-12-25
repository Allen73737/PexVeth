import type { FastifyInstance } from "fastify";
import { API_PATHS, DecideWorkflowRunRequestSchema, RunWorkflowRequestSchema, SaveWorkflowRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import { AppError } from "../../core/errors";
import type { WorkflowService } from "../../services/workflows/service";
import { authContext, parseBody, requireAuth } from "./auth";

type Id = { Params: { workflowId: string } };
type RunId = { Params: { runId: string } };

/** Workflows and their runs (D-032), plus the public webhook address that starts one. */
export function registerWorkflowRoutes(app: FastifyInstance, deps: { auth: AuthService; workflows: WorkflowService }): void {
  const { workflows } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };
  const me = (r: Parameters<typeof authContext>[0]) => authContext(r).userId;

  app.get(API_PATHS.workflows, guard, async (request) => ({ workflows: await workflows.list(me(request)), available: workflows.available }));
  app.post(API_PATHS.workflows, { ...guard, bodyLimit: 1024 * 1024 }, async (request, reply) =>
    reply.status(201).send({ workflow: await workflows.create(me(request), parseBody(SaveWorkflowRequestSchema, request.body)) }),
  );
  app.get<Id>(API_PATHS.workflow, guard, async (request) => ({ workflow: await workflows.get(me(request), request.params.workflowId) }));
  app.put<Id>(API_PATHS.workflow, { ...guard, bodyLimit: 1024 * 1024 }, async (request) => ({
    workflow: await workflows.update(me(request), request.params.workflowId, parseBody(SaveWorkflowRequestSchema, request.body)),
  }));
  app.delete<Id>(API_PATHS.workflow, guard, async (request, reply) => {
    await workflows.remove(me(request), request.params.workflowId);
    return reply.status(204).send();
  });

  app.post<Id>(API_PATHS.workflowRunNow, { ...guard, bodyLimit: 256 * 1024 }, async (request, reply) => {
    const { input } = parseBody(RunWorkflowRequestSchema, request.body ?? {});
    return reply.status(202).send({ run: await workflows.start(me(request), request.params.workflowId, "manual", input) });
  });

  /** The webhook address. `?renew=1` replaces it, so the old one stops working. */
  app.post<Id & { Querystring: { renew?: string } }>(API_PATHS.workflowHook, guard, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const token = await workflows.hook(me(request), request.params.workflowId, request.query.renew === "1");
    return { url: `${request.protocol}://${request.host}${API_PATHS.hook.replace(":token", token)}` };
  });

  app.get<Id>(API_PATHS.workflowRuns, guard, async (request) => ({ runs: await workflows.runs(me(request), request.params.workflowId) }));
  app.get<RunId>(API_PATHS.workflowRun, guard, async (request) => ({ run: await workflows.run(me(request), request.params.runId) }));
  app.post<RunId>(API_PATHS.workflowRunDecide, guard, async (request) => {
    const { approve } = parseBody(DecideWorkflowRunRequestSchema, request.body);
    return { run: await workflows.decide(me(request), request.params.runId, approve) };
  });
  app.post<RunId>(API_PATHS.workflowRunCancel, guard, async (request) => ({ run: await workflows.cancel(me(request), request.params.runId) }));

  // Public: the long secret token in the address is the only key. Answers before the steps run.
  const hook = async (request: { params: { token: string }; query: unknown; body?: unknown }, reply: { status: (n: number) => { send: (v: unknown) => unknown }; header: (k: string, v: string) => unknown }) => {
    reply.header("cache-control", "no-store");
    const token = request.params.token;
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new AppError("not_found", "No workflow has this address.");
    const runId = await workflows.startFromHook(token, { body: request.body ?? null, query: request.query ?? {}, receivedAt: new Date().toISOString() });
    return reply.status(202).send({ runId });
  };
  app.post<{ Params: { token: string } }>(API_PATHS.hook, { bodyLimit: 256 * 1024 }, (request, reply) => hook(request, reply));
  app.get<{ Params: { token: string } }>(API_PATHS.hook, (request, reply) => hook(request, reply));
}
