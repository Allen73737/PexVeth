import type { FastifyError, FastifyInstance } from "fastify";
import { AppError, toEnvelope } from "../../core/errors";

/**
 * Normalises every failure into the ApiErrorEnvelope. Internal details are
 * logged (with redaction applied by the logger) and never sent to the client.
 */
export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((error: FastifyError | AppError, request, reply) => {
    if (error instanceof AppError) {
      if (error.status >= 500) request.log.error({ err: error }, error.message);
      return reply.status(error.status).send(toEnvelope(error.code, error.message, request.id, error.details));
    }

    if (error.validation) {
      return reply.status(400).send(
        toEnvelope("validation_failed", "Request validation failed", request.id, {
          issues: error.validation.map((v) => ({ path: v.instancePath, message: v.message })),
        }),
      );
    }

    if (error.statusCode === 413) {
      return reply.status(413).send(toEnvelope("payload_too_large", "Request body is too large", request.id));
    }

    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      // Fastify-generated client errors (bad JSON, unsupported media type, …). Their messages are safe.
      return reply.status(error.statusCode).send(toEnvelope("validation_failed", error.message, request.id));
    }

    request.log.error({ err: error }, "unhandled error");
    return reply.status(500).send(toEnvelope("internal_error", "An unexpected error occurred", request.id));
  });

  app.setNotFoundHandler((request, reply) => {
    reply.status(404).send(toEnvelope("not_found", `Route ${request.method} ${request.url.split("?")[0]} not found`, request.id));
  });
}
