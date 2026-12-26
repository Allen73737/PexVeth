/** Making pictures from words (D-045). */
import { z } from "zod";

export const PICTURE_SHAPES = ["square", "wide", "tall"] as const;
export const PictureShapeSchema = z.enum(PICTURE_SHAPES);
export type PictureShape = z.infer<typeof PictureShapeSchema>;

export const PictureMakerSchema = z.object({
  /** `cloudflare:<model>`, `sdwebui:<checkpoint>` or `openai_compatible:<model>`. */
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  /** Runs on this PC, so it is free and the words stay here. */
  local: z.boolean(),
  /** Can start from a picture instead of nothing. */
  edits: z.boolean(),
  /** Can make wide and tall pictures. */
  shapes: z.boolean(),
});
export type PictureMaker = z.infer<typeof PictureMakerSchema>;
export const PictureMakersResponseSchema = z.object({ makers: z.array(PictureMakerSchema) });

const PICTURE_MAX_CHARS = 7_000_000;
export const PicturePromptSchema = z.string().trim().min(1, "Say what the picture should show").max(4_000);
export const MakePictureRequestSchema = z.object({
  prompt: PicturePromptSchema,
  maker: z.string().min(1).max(300),
  shape: PictureShapeSchema.default("square"),
  /** Start from this picture. */
  source: z
    .string()
    .max(PICTURE_MAX_CHARS, "The picture is too large (max about 5 MB)")
    .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, "Must be a PNG, JPEG or WebP picture")
    .optional(),
});
export type MakePictureRequest = z.input<typeof MakePictureRequestSchema>;
