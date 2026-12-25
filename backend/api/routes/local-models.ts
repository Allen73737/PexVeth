import type { FastifyInstance } from "fastify";
import { API_PATHS, LocalModelNameRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import type { LocalModelService } from "../../services/local-models/service";
import { authContext, parseBody, requireAuth } from "./auth";

/** Ollama models on this PC: list, download, remove, speed test (D-031). */
export function registerLocalModelRoutes(app: FastifyInstance, deps: { auth: AuthService; localModels: LocalModelService }): void {
  const { localModels } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };
  const name = (body: unknown) => parseBody(LocalModelNameRequestSchema, body).name;

  app.get(API_PATHS.localModels, guard, async () => localModels.state());

  app.post(API_PATHS.localModelPull, guard, async (request, reply) => {
    authContext(request);
    await localModels.pull(name(request.body));
    return reply.status(202).send({ ok: true });
  });

  app.post(API_PATHS.localModelPullCancel, guard, async (request) => {
    localModels.cancel(name(request.body));
    return { ok: true };
  });

  app.post(API_PATHS.localModelRemove, guard, async (request) => {
    await localModels.remove(name(request.body));
    return { ok: true };
  });

  app.post(API_PATHS.localModelBenchmark, guard, async (request) => localModels.benchmark(name(request.body)));
}
