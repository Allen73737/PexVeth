import type { FastifyInstance } from "fastify";
import { API_PATHS, GitHubRepoSchema, OpenPullRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import { AppError } from "../../core/errors";
import type { ConnectionService } from "../../services/connections/service";
import { authContext, parseBody, requireAuth } from "./auth";

/** Issues in, pull requests out, with the user's own token (D-048). */
export function registerGitHubRoutes(app: FastifyInstance, deps: { auth: AuthService; connections: ConnectionService }): void {
  const guard = { preHandler: requireAuth(deps.auth) };
  const repoOf = (query: { repo?: unknown }) => parseBody(GitHubRepoSchema, query.repo);

  app.get<{ Querystring: { repo?: string } }>(API_PATHS.githubIssues, guard, async (request) => {
    const repo = repoOf(request.query);
    return { issues: await (await deps.connections.github(authContext(request).userId)).issues(repo) };
  });

  app.get<{ Params: { number: string }; Querystring: { repo?: string } }>(API_PATHS.githubIssue, guard, async (request) => {
    const repo = repoOf(request.query);
    if (!/^[1-9]\d{0,9}$/.test(request.params.number)) throw new AppError("validation_failed", "Must be an issue number");
    return { issue: await (await deps.connections.github(authContext(request).userId)).issue(repo, Number(request.params.number)) };
  });

  /** Called only after the user has read the change and pressed the button. */
  app.post(API_PATHS.githubPulls, guard, async (request, reply) => {
    const body = parseBody(OpenPullRequestSchema, request.body);
    return reply.status(201).send(await (await deps.connections.github(authContext(request).userId)).openPullRequest(body));
  });
}
