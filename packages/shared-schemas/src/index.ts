/**
 * Runtime-validated domain schemas shared by frontend, backend and future clients.
 * Types are inferred from schemas so the two can never drift.
 */
import { z } from "zod";

export const ModelCapabilitySchema = z.enum([
  "chat",
  "streaming",
  "tool_calling",
  "vision",
  "image_generation",
  "json_mode",
  "structured_output",
  "embeddings",
  "audio_transcription",
  "audio_output",
  "reasoning",
]);
export type ModelCapability = z.infer<typeof ModelCapabilitySchema>;

export const TaskCategorySchema = z.enum([
  "general_chat",
  "reasoning",
  "coding",
  "code_review",
  "debugging",
  "research",
  "summarization",
  "image_understanding",
  "image_generation",
  "audio_transcription",
  "embeddings",
  "structured_output",
]);
export type TaskCategory = z.infer<typeof TaskCategorySchema>;

export const ChatRoleSchema = z.enum(["system", "user", "assistant", "tool"]);
export type ChatRole = z.infer<typeof ChatRoleSchema>;

export const TextPartSchema = z.object({ type: z.literal("text"), text: z.string() });
export const ImagePartSchema = z.object({
  type: z.literal("image"),
  /** https: URL or data: URL. Adapters reject parts the model cannot accept. */
  url: z.string().min(1),
  mimeType: z.string().optional(),
});
export const ContentPartSchema = z.discriminatedUnion("type", [TextPartSchema, ImagePartSchema]);
export type ContentPart = z.infer<typeof ContentPartSchema>;

export const ChatMessageSchema = z.object({
  role: ChatRoleSchema,
  content: z.union([z.string(), z.array(ContentPartSchema).min(1)]),
  name: z.string().max(64).optional(),
  toolCallId: z.string().optional(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

/** Token usage. Fields are null when the provider did not report them; never estimated here. */
export const TokenUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  source: z.enum(["provider_reported", "estimated"]),
});
export type TokenUsage = z.infer<typeof TokenUsageSchema>;

export const ThemePreferenceSchema = z.enum(["dark", "light", "system"]);
