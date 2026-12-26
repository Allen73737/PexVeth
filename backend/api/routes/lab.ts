import type { FastifyInstance } from "fastify";
import { API_PATHS, RunLabRequestSchema, SaveLabSetRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import type { LabService } from "../../services/lab/service";
import { authContext, parseBody, requireAuth } from "./auth";

type SetParams = { Params: { setId: string } };
type RunParams = { Params: { runId: string } };

export function registerLabRoutes(app: FastifyInstance, deps: { auth: AuthService; lab: LabService }): void {
  const { lab } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };
  app.get(API_PATHS.labSets, guard, async (request) => ({ sets: await lab.sets(authContext(request).userId) }));
  // Many long prompts together can pass the usual limit.
  const big = { ...guard, bodyLimit: 4 * 1024 * 1024 };
  app.post(API_PATHS.labSets, big, async (request, reply) => reply.status(201).send({ set: await lab.createSet(authContext(request).userId, parseBody(SaveLabSetRequestSchema, request.body)) }));
  app.put<SetParams>(API_PATHS.labSet, big, async (request) => ({ set: await lab.updateSet(authContext(request).userId, request.params.setId, parseBody(SaveLabSetRequestSchema, request.body)) }));
  app.delete<SetParams>(API_PATHS.labSet, guard, async (request, reply) => {
    await lab.removeSet(authContext(request).userId, request.params.setId);
    return reply.status(204).send();
  });
  app.get<SetParams>(API_PATHS.labSetRuns, guard, async (request) => ({ runs: await lab.runs(authContext(request).userId, request.params.setId) }));
  app.post<SetParams>(API_PATHS.labSetRuns, guard, async (request, reply) => reply.status(202).send({ run: await lab.start(authContext(request).userId, request.params.setId, parseBody(RunLabRequestSchema, request.body)) }));
  app.get<RunParams>(API_PATHS.labRun, guard, async (request) => ({ run: await lab.run(authContext(request).userId, request.params.runId) }));
  app.post<RunParams>(API_PATHS.labRunStop, guard, async (request) => ({ run: await lab.stop(authContext(request).userId, request.params.runId) }));
}
