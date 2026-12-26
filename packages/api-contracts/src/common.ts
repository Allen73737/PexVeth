/** Pieces shared by the contract files. Kept apart from index.ts so those files never import it in a circle. */
import { z } from "zod";

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 256;

export const EmailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const DeviceInfoSchema = z.object({
  name: z.string().trim().min(1).max(120),
  platform: z.enum(["windows", "android", "web"]),
  appVersion: z.string().trim().max(40).optional(),
});
export type DeviceInfo = z.infer<typeof DeviceInfoSchema>;
