import type { FastifyInstance } from "fastify";
import { API_PATHS, OpenBrowserRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import type { BrowserService } from "../../services/browser/service";
import { authContext, parseBody, requireAuth } from "./auth";

/** The agents' browser (D-049) and recording in it (D-050). */
export function registerBrowserRoutes(app: FastifyInstance, deps: { auth: AuthService; browser: BrowserService }): void {
  const { browser } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };

  app.get(API_PATHS.browser, guard, (request) => browser.status(authContext(request).userId));

  app.post(API_PATHS.browser, guard, async (request) => {
    const body = parseBody(OpenBrowserRequestSchema, request.body);
    return browser.show(authContext(request).userId, body.url, body.record);
  });

  app.delete<{ Querystring: { data?: string } }>(API_PATHS.browser, guard, async (request) => {
    const { userId } = authContext(request);
    await (request.query.data === "true" ? browser.clear(userId) : browser.close(userId));
    return browser.status(userId);
  });

  app.post(API_PATHS.browserPick, guard, async (request, reply) => {
    await browser.pick(authContext(request).userId);
    return reply.status(204).send();
  });

  app.post(API_PATHS.browserRecorded, guard, async (request) => ({ actions: await browser.stopRecording(authContext(request).userId) }));
}
