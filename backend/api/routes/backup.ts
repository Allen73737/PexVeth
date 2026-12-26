import type { FastifyInstance } from "fastify";
import { API_PATHS, BackupFolderRequestSchema, OpenBackupRequestSchema, SetUpBackupRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import type { BackupService } from "../../services/sync/backup";
import { authContext, parseBody, requireAuth } from "./auth";

/** Encrypted backups and restoring them (D-037). The passphrase goes in and never comes back. */
export function registerBackupRoutes(app: FastifyInstance, deps: { auth: AuthService; backups: BackupService }): void {
  const { backups } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };

  app.get(API_PATHS.backup, guard, async (request) => backups.state(authContext(request).userId));

  app.put(API_PATHS.backup, guard, async (request) => {
    const ownerId = authContext(request).userId;
    await backups.configure(ownerId, parseBody(SetUpBackupRequestSchema, request.body));
    return backups.state(ownerId);
  });

  app.delete(API_PATHS.backup, guard, async (request, reply) => {
    await backups.disable(authContext(request).userId);
    return reply.status(204).send();
  });

  app.post(API_PATHS.backupRun, guard, async (request) => ({ file: await backups.run(authContext(request).userId) }));

  app.post(API_PATHS.backupFiles, guard, async (request) => ({ files: await backups.list(parseBody(BackupFolderRequestSchema, request.body).folder) }));

  app.post(API_PATHS.backupPreview, guard, async (request) => backups.preview(parseBody(OpenBackupRequestSchema, request.body)));

  app.post(API_PATHS.backupRestore, guard, async (request) => backups.restore(authContext(request).userId, parseBody(OpenBackupRequestSchema, request.body)));
}
