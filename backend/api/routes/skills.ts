import type { FastifyInstance } from "fastify";
import { API_PATHS, CreateSkillRequestSchema, UpdateSkillRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import type { SkillService } from "../../services/extensions/skills";
import { authContext, parseBody, requireAuth } from "./auth";

type IdParams = { Params: { skillId: string } };

export function registerSkillRoutes(app: FastifyInstance, deps: { auth: AuthService; skills: SkillService }): void {
  const { skills } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };

  app.get(API_PATHS.skills, guard, async (request) => ({ skills: await skills.list(authContext(request).userId) }));

  app.post(API_PATHS.skills, guard, async (request, reply) => {
    const body = parseBody(CreateSkillRequestSchema, request.body ?? {});
    return reply.status(201).send({ skill: await skills.create(authContext(request).userId, body) });
  });

  app.patch<IdParams>(API_PATHS.skill, guard, async (request) => {
    const body = parseBody(UpdateSkillRequestSchema, request.body);
    return { skill: await skills.update(authContext(request).userId, request.params.skillId, body) };
  });

  app.delete<IdParams>(API_PATHS.skill, guard, async (request, reply) => {
    await skills.remove(authContext(request).userId, request.params.skillId);
    return reply.status(204).send();
  });
}
