/** Password change, recovery codes and backups (D-036, D-037). */
import { z } from "zod";
import { DeviceInfoSchema, EmailSchema, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "./common";

const NewPassword = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);

export const ChangePasswordRequestSchema = z.object({ currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH), newPassword: NewPassword });
export const RecoveryStateSchema = z.object({ remaining: z.number().int().nonnegative(), createdAt: z.string().nullable() });
export type RecoveryState = z.infer<typeof RecoveryStateSchema>;
/** The password is asked for again, so an unlocked PC alone can't mint a way back in. */
export const CreateRecoveryCodesRequestSchema = z.object({ password: z.string().min(1).max(PASSWORD_MAX_LENGTH) });
export const RecoveryCodesResponseSchema = z.object({ codes: z.array(z.string()) });
export const RecoverAccountRequestSchema = z.object({ email: EmailSchema, code: z.string().trim().min(1).max(64), newPassword: NewPassword, device: DeviceInfoSchema });
export type RecoverAccountRequest = z.infer<typeof RecoverAccountRequestSchema>;

export const BACKUP_PASSPHRASE_MIN = 10;
const Folder = z.string().trim().min(1).max(1000);
const Passphrase = z.string().min(BACKUP_PASSPHRASE_MIN).max(200);

export const BackupFileSchema = z.object({ name: z.string(), bytes: z.number(), at: z.string() });
export type BackupFile = z.infer<typeof BackupFileSchema>;
export const BackupStateSchema = z.object({
  available: z.boolean(),
  settings: z.object({ folder: z.string(), auto: z.boolean(), keep: z.number().int(), lastRunAt: z.string().nullable(), lastError: z.string().nullable() }).nullable(),
  files: z.array(BackupFileSchema),
});
export type BackupState = z.infer<typeof BackupStateSchema>;
export const SetUpBackupRequestSchema = z.object({
  folder: Folder,
  /** Left out when only the schedule changes; the saved one is kept. */
  passphrase: Passphrase.optional(),
  auto: z.boolean().default(true),
  keep: z.number().int().min(1).max(60).default(14),
});
export const BackupRunResponseSchema = z.object({ file: BackupFileSchema });
export const BackupFolderRequestSchema = z.object({ folder: Folder });
export const BackupFilesResponseSchema = z.object({ files: z.array(BackupFileSchema) });
export const OpenBackupRequestSchema = z.object({ folder: Folder, name: z.string().regex(/^[A-Za-z0-9-]{1,80}\.pvbackup$/), passphrase: z.string().min(1).max(200) });
export type OpenBackupRequest = z.infer<typeof OpenBackupRequestSchema>;
export const BackupContentsSchema = z.object({
  at: z.string(),
  chats: z.number(),
  messages: z.number(),
  projects: z.number(),
  agents: z.number(),
  skills: z.number(),
  memories: z.number(),
  workflows: z.number(),
  aliases: z.number(),
});
export type BackupContents = z.infer<typeof BackupContentsSchema>;
export const RestoreResponseSchema = z.object({ added: z.number(), updated: z.number() });
