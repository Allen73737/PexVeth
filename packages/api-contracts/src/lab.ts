/** The model test lab: the user's own prompts, scored on several models (D-046). */
import { z } from "zod";

export const LAB_MAX_CASES = 50;
export const LAB_MAX_MODELS = 8;
export const LAB_MAX_TRIES = 3;

/** How an answer is marked. The first four are exact; `judge` asks a model to mark it. */
export const LabCheckSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("contains"), value: z.string().trim().min(1, "Say what the answer must contain").max(2_000) }),
  z.object({ type: z.literal("equals"), value: z.string().trim().min(1, "Say what the answer must be").max(2_000) }),
  z.object({ type: z.literal("matches"), value: z.string().min(1, "Give a pattern").max(500) }),
  z.object({ type: z.literal("json"), value: z.string().max(500).default("") }),
  z.object({ type: z.literal("judge"), value: z.string().trim().min(1, "Describe a good answer").max(4_000) }),
]);
export type LabCheck = z.infer<typeof LabCheckSchema>;

export const LabCaseSchema = z.object({ id: z.string().min(1).max(40), prompt: z.string().trim().min(1, "Write a prompt").max(20_000), check: LabCheckSchema });
export type LabCase = z.infer<typeof LabCaseSchema>;

const name = z.string().trim().min(1, "Give the test a name").max(80);
const ref = z.string().min(3).max(300).regex(/^[^:]+:.+$/, "Must be an exact model");
export const SaveLabSetRequestSchema = z.object({
  name,
  instructions: z.string().max(8_000).default(""),
  cases: z
    .array(LabCaseSchema)
    .min(1, "Add at least one prompt")
    .max(LAB_MAX_CASES)
    .refine((c) => new Set(c.map((x) => x.id)).size === c.length, "Each prompt needs its own id"),
});
export type SaveLabSetRequest = z.input<typeof SaveLabSetRequestSchema>;
export const LabSetSchema = SaveLabSetRequestSchema.extend({ id: z.string(), updatedAt: z.string() });
export type LabSet = z.infer<typeof LabSetSchema>;
export const LabSetListResponseSchema = z.object({ sets: z.array(LabSetSchema) });
export const LabSetResponseSchema = z.object({ set: LabSetSchema });

export const RunLabRequestSchema = z.object({
  models: z
    .array(ref)
    .min(1, "Choose a model")
    .max(LAB_MAX_MODELS)
    .refine((m) => new Set(m).size === m.length, "Each model can appear once"),
  /** Marks the `judge` prompts. Needed when there are any. */
  judge: ref.optional(),
  tries: z.number().int().min(1).max(LAB_MAX_TRIES).default(1),
});
export type RunLabRequest = z.input<typeof RunLabRequestSchema>;

export const LabAnswerSchema = z.object({
  model: z.string(),
  caseId: z.string(),
  try: z.number().int(),
  text: z.string(),
  /** 0 to 1. Null when there is no mark: the model failed, or the judge did. */
  score: z.number().nullable(),
  why: z.string().nullable(),
  error: z.string().nullable(),
  latencyMs: z.number().nullable(),
  outputTokens: z.number().nullable(),
  /** Millionths of a dollar for the answer itself. Null when the price is unknown. */
  costMicros: z.number().nullable(),
});
export type LabAnswer = z.infer<typeof LabAnswerSchema>;

export const LabRunSchema = z.object({
  id: z.string(),
  setId: z.string(),
  status: z.enum(["running", "done", "stopped"]),
  models: z.array(z.string()),
  judge: z.string().nullable(),
  tries: z.number(),
  /** The prompts as they were when it ran. */
  cases: z.array(LabCaseSchema),
  answers: z.array(LabAnswerSchema),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type LabRun = z.infer<typeof LabRunSchema>;
export const LabRunListResponseSchema = z.object({ runs: z.array(LabRunSchema) });
export const LabRunResponseSchema = z.object({ run: LabRunSchema });

export interface LabStanding {
  model: string;
  /** Average mark from 0 to 1. A failed answer counts as 0; one the judge couldn't mark is left out. */
  quality: number | null;
  failed: number;
  marked: number;
  /** The middle answer's time, so one slow answer doesn't decide. */
  medianMs: number | null;
  /** Null when any price is unknown. */
  costMicros: number | null;
}

const middle = (values: number[]): number | null => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const i = s.length >> 1;
  return s.length % 2 ? s[i]! : (s[i - 1]! + s[i]!) / 2;
};

/** The models in order: best quality first; within two points of each other, cheaper then faster first. */
export function labStandings(run: Pick<LabRun, "models" | "answers">): LabStanding[] {
  const rows = run.models.map((model): LabStanding => {
    const all = run.answers.filter((a) => a.model === model);
    const marks = all.flatMap((a) => (a.error ? [0] : a.score === null ? [] : [a.score]));
    const good = all.filter((a) => !a.error);
    return {
      model,
      quality: marks.length ? marks.reduce((x, y) => x + y, 0) / marks.length : null,
      failed: all.filter((a) => a.error).length,
      marked: marks.length,
      medianMs: middle(good.flatMap((a) => a.latencyMs ?? [])),
      costMicros: good.length && good.every((a) => a.costMicros !== null) ? good.reduce((n, a) => n + a.costMicros!, 0) : null,
    };
  });
  // Whole bands of two points keep the order consistent, which "nearly equal" pairs would not.
  const band = (q: number | null) => (q === null ? -1 : Math.round(q * 50));
  const last = Number.MAX_SAFE_INTEGER;
  return rows.sort((a, b) => band(b.quality) - band(a.quality) || (a.costMicros ?? last) - (b.costMicros ?? last) || (a.medianMs ?? last) - (b.medianMs ?? last));
}
