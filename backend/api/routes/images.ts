import type { FastifyInstance } from "fastify";
import { API_PATHS, MakePictureRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import type { ConversationService } from "../../services/chat/service";
import type { ImageService } from "../../services/images/service";
import { authContext, parseBody, requireAuth } from "./auth";

/** Pictures from words, in a chat (D-045). */
export function registerImageRoutes(app: FastifyInstance, deps: { auth: AuthService; images: ImageService; conversations: ConversationService }): void {
  const guard = { preHandler: requireAuth(deps.auth) };
  app.get(API_PATHS.pictureMakers, guard, async () => ({ makers: await deps.images.makers() }));

  /** Nothing is stored unless a picture was made, so a failure leaves the chat as it was. */
  app.post<{ Params: { conversationId: string } }>(API_PATHS.conversationPicture, { ...guard, bodyLimit: 8 * 1024 * 1024 }, async (request, reply) => {
    const ownerId = authContext(request).userId;
    const body = parseBody(MakePictureRequestSchema, request.body);
    await deps.conversations.requireConversation(ownerId, request.params.conversationId);
    const abort = new AbortController();
    reply.raw.on("close", () => abort.abort());
    const made = await deps.images.make({ ...body, signal: abort.signal });
    await deps.conversations.addPicture(ownerId, request.params.conversationId, {
      prompt: body.prompt,
      image: made.image,
      modelRef: made.maker.id,
      latencyMs: made.latencyMs,
      edited: !!body.source,
    });
    return reply.status(201).send({ ok: true });
  });
}
