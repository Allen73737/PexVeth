import type { FastifyInstance } from "fastify";
import { AddKnowledgeFolderRequestSchema, API_PATHS, KnowledgeAnswerRequestSchema, KnowledgeSearchRequestSchema, UpdateKnowledgeFolderRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import type { KnowledgeService } from "../../services/knowledge/service";
import { authContext, parseBody, requireAuth } from "./auth";

type Id = { Params: { folderId: string } };

/** One search over everything PexVeth knows, an answer with sources, and the folders it reads (D-034). */
export function registerKnowledgeRoutes(app: FastifyInstance, deps: { auth: AuthService; knowledge: KnowledgeService }): void {
  const { knowledge } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };
  const me = (r: Parameters<typeof authContext>[0]) => authContext(r).userId;

  app.post(API_PATHS.knowledgeSearch, guard, async (request) => knowledge.search(me(request), parseBody(KnowledgeSearchRequestSchema, request.body)));
  app.post(API_PATHS.knowledgeAnswer, guard, async (request) => knowledge.answer(me(request), parseBody(KnowledgeAnswerRequestSchema, request.body)));

  app.get(API_PATHS.knowledgeFolders, guard, async (request) => ({ folders: await knowledge.folders(me(request)), available: knowledge.available }));
  app.post(API_PATHS.knowledgeFolders, guard, async (request, reply) =>
    reply.status(201).send({ folder: await knowledge.addFolder(me(request), parseBody(AddKnowledgeFolderRequestSchema, request.body)) }),
  );
  app.patch<Id>(API_PATHS.knowledgeFolder, guard, async (request) => ({
    folder: await knowledge.updateFolder(me(request), request.params.folderId, parseBody(UpdateKnowledgeFolderRequestSchema, request.body)),
  }));
  app.delete<Id>(API_PATHS.knowledgeFolder, guard, async (request, reply) => {
    await knowledge.removeFolder(me(request), request.params.folderId);
    return reply.status(204).send();
  });
  app.post<Id>(API_PATHS.knowledgeFolderReindex, guard, async (request) => ({ folder: await knowledge.refreshFolder(me(request), request.params.folderId) }));
}
