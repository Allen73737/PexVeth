/** Turning speech to text, on this PC where possible, and notes from meetings (D-052). */
import { z } from "zod";

export const VoiceStateSchema = z.object({
  /** Where speech is turned into text now: a Whisper server on this PC, Groq, or nowhere. */
  uses: z.enum(["local", "groq"]).nullable(),
});
export type VoiceState = z.infer<typeof VoiceStateSchema>;

/** A minute or less of 16 kHz speech: about 2 MB before encoding. */
export const MeetingAudioRequestSchema = z.object({
  audio: z.string().max(8_000_000).regex(/^data:audio\/wav;base64,/, "Unsupported audio"),
  /** Milliseconds from the start of the meeting. */
  at: z.number().int().min(0).max(24 * 3_600_000),
  /** From the microphone, or from what the PC played. */
  who: z.enum(["me", "them"]),
});
export type MeetingAudioRequest = z.infer<typeof MeetingAudioRequestSchema>;
export const MeetingLineSchema = z.object({ at: z.number(), who: z.enum(["me", "them"]), text: z.string() });
export type MeetingLine = z.infer<typeof MeetingLineSchema>;

export const MeetingSummarySchema = z.object({ id: z.string(), title: z.string(), createdAt: z.string(), hasNotes: z.boolean(), minutes: z.number().int() });
export type MeetingSummary = z.infer<typeof MeetingSummarySchema>;
export const MeetingSchema = MeetingSummarySchema.extend({ lines: z.array(MeetingLineSchema), notes: z.string(), conversationId: z.string().nullable() });
export type Meeting = z.infer<typeof MeetingSchema>;

export const MEETING_NOTES_MAX = 60_000;
export const CreateMeetingRequestSchema = z.object({ title: z.string().trim().min(1).max(120) });
export const UpdateMeetingRequestSchema = z.object({ title: z.string().trim().min(1).max(120).optional(), notes: z.string().max(MEETING_NOTES_MAX).optional() });
export const MeetingNotesRequestSchema = z.object({ model: z.string().min(1).max(300), allowPaid: z.boolean().default(false) });
export const MeetingChatRequestSchema = z.object({ model: z.string().min(1).max(300) });
export const MeetingListResponseSchema = z.object({ meetings: z.array(MeetingSummarySchema) });
export const MeetingResponseSchema = z.object({ meeting: MeetingSchema });
export const MeetingAudioResponseSchema = z.object({ text: z.string() });
