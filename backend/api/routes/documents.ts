import type { FastifyInstance } from "fastify";
import { API_PATHS, DOCUMENT_MAX_BYTES, ExtractDocumentRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import { extractDocument } from "../../services/documents/extract";
import { parseBody, requireAuth } from "./auth";

/** Text out of PDFs and office files (D-038). Nothing is stored. */
export function registerDocumentRoutes(app: FastifyInstance, deps: { auth: AuthService }): void {
  app.post(API_PATHS.documentExtract, { preHandler: requireAuth(deps.auth), bodyLimit: Math.ceil(DOCUMENT_MAX_BYTES * 1.4) }, async (request) => {
    const { name, data, maxChars } = parseBody(ExtractDocumentRequestSchema, request.body);
    return extractDocument(name, Buffer.from(data, "base64"), maxChars);
  });
}
