import type { FastifyInstance } from "fastify";
import { API_PATHS, CreateProjectRequestSchema, UpdateProjectRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import type { ProjectService } from "../../services/project-management/service";
import { authContext, parseBody, requireAuth } from "./auth";

type IdParams = { Params: { projectId: string } };

export function registerProjectRoutes(app: FastifyInstance, deps: { auth: AuthService; projects: ProjectService }): void {
  const { projects } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };

  app.get(API_PATHS.projects, guard, async (request) => ({ projects: await projects.list(authContext(request).userId) }));

  app.post(API_PATHS.projects, guard, async (request, reply) => {
    const body = parseBody(CreateProjectRequestSchema, request.body ?? {});
    return reply.status(201).send({ project: await projects.create(authContext(request).userId, body) });
  });

  app.get<IdParams>(API_PATHS.project, guard, async (request) => ({
    project: await projects.get(authContext(request).userId, request.params.projectId),
  }));

  app.patch<IdParams>(API_PATHS.project, guard, async (request) => {
    const body = parseBody(UpdateProjectRequestSchema, request.body);
    return { project: await projects.update(authContext(request).userId, request.params.projectId, body) };
  });

  app.delete<IdParams>(API_PATHS.project, guard, async (request, reply) => {
    await projects.remove(authContext(request).userId, request.params.projectId);
    return reply.status(204).send();
  });
}
