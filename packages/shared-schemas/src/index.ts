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

/** A function call requested by the model. `arguments` is the JSON text exactly as the model produced it. */
export const ToolCallSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(64),
  arguments: z.string().max(200_000),
});
export type ToolCall = z.infer<typeof ToolCallSchema>;

/** A function the model may call (OpenAI "function" tool). `parameters` is a JSON Schema object. */
export const ToolDefinitionSchema = z.object({
  name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  description: z.string().max(4_000).optional(),
  parameters: z.record(z.string(), z.unknown()).optional(),
});
export type ToolDefinition = z.infer<typeof ToolDefinitionSchema>;

export type ToolChoice = "auto" | "none" | "required" | { name: string };

export const ChatMessageSchema = z.object({
  role: ChatRoleSchema,
  content: z.union([z.string(), z.array(ContentPartSchema).min(1)]),
  name: z.string().max(64).optional(),
  toolCallId: z.string().optional(),
  /** Assistant turns that called tools. */
  toolCalls: z.array(ToolCallSchema).max(64).optional(),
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

export const ReasoningEffortSchema = z.enum(["low", "medium", "high"]);
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;
