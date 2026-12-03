import type { FastifyInstance, FastifyRequest } from "fastify";
import type { z } from "zod";
import {
  API_PATHS,
  LoginRequestSchema,
  RefreshRequestSchema,
  RegisterRequestSchema,
  type SessionListResponse,
} from "@pexveth/api-contracts";
import type { AuthContext, AuthService, RequestMeta } from "../../auth/service";
import { AppError } from "../../core/errors";

declare module "fastify" {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}

export function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new AppError("validation_failed", "Request validation failed", {
      issues: parsed.error.issues.map((i) => ({ path: `/${i.path.join("/")}`, message: i.message })),
    });
  }
  return parsed.data;
}

const meta = (request: FastifyRequest): RequestMeta => ({ ip: request.ip });

/** preHandler that requires `Authorization: Bearer <access token>`. */
export function requireAuth(auth: AuthService) {
  return async (request: FastifyRequest): Promise<void> => {
    const header = request.headers.authorization;
    const match = typeof header === "string" ? /^Bearer\s+(\S+)$/i.exec(header) : null;
    if (!match?.[1]) throw new AppError("unauthenticated", "Sign in to continue");
    request.auth = await auth.authenticate(match[1]);
  };
}

export function authContext(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new AppError("unauthenticated", "Sign in to continue");
  return request.auth;
}

export function registerAuthRoutes(app: FastifyInstance, deps: { auth: AuthService }): void {
  const { auth } = deps;
  const guard = { preHandler: requireAuth(auth) };

  app.post(API_PATHS.authRegister, async (request, reply) => {
    const body = parseBody(RegisterRequestSchema, request.body);
    return reply.status(201).send(await auth.register(body, meta(request)));
  });

  app.post(API_PATHS.authLogin, async (request) => {
    return auth.login(parseBody(LoginRequestSchema, request.body), meta(request));
  });

  app.post(API_PATHS.authRefresh, async (request) => {
    return auth.refresh(parseBody(RefreshRequestSchema, request.body).refreshToken, meta(request));
  });

  app.post(API_PATHS.authLogout, guard, async (request, reply) => {
    await auth.logout(authContext(request), meta(request));
    return reply.status(204).send();
  });

  app.get(API_PATHS.authMe, guard, async (request) => ({ user: await auth.me(authContext(request)) }));

  app.get(API_PATHS.authSessions, guard, async (request): Promise<SessionListResponse> => {
    return { sessions: await auth.listSessions(authContext(request)) };
  });

  app.delete<{ Params: { sessionId: string } }>(API_PATHS.authSession, guard, async (request, reply) => {
    const ctx = authContext(request);
    await auth.revokeSession(ctx.userId, request.params.sessionId, meta(request));
    return reply.status(204).send();
  });
}
