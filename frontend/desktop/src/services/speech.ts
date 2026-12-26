import { API_PATHS, VoiceStateSchema } from "@pexveth/api-contracts";
import { sessionActions } from "../stores/session";

/** Where speech is turned into text: this PC, Groq, or nowhere yet. */
export const VOICE_KEY = ["voice"];
export const voiceState = async () => VoiceStateSchema.parse(await sessionActions.request(API_PATHS.voice));
