import type { FastifyInstance } from "fastify";
import { API_PATHS, TranscribeRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import { AppError } from "../../core/errors";
import { parseBody, requireAuth } from "./auth";

const GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
const MODEL = "whisper-large-v3-turbo";

/** Speech to text for voice chat, through the user's own Groq key. Audio is passed on and not stored. */
export function registerVoiceRoutes(app: FastifyInstance, deps: { auth: AuthService; groqKey: string | undefined; fetchImpl?: typeof fetch }): void {
  app.post(API_PATHS.voiceTranscribe, { preHandler: requireAuth(deps.auth), bodyLimit: 12 * 1024 * 1024 }, async (request) => {
    const { audio } = parseBody(TranscribeRequestSchema, request.body);
    if (!deps.groqKey) {
      throw new AppError("unavailable", "Voice needs a Groq key. Add one in Settings, Providers and keys. Windows' own dictation (Win+H) also works in the message box.");
    }
    const type = audio.slice(5, audio.indexOf(";"));
    const form = new FormData();
    form.set("file", new Blob([Buffer.from(audio.slice(audio.indexOf(",") + 1), "base64")], { type }), `speech.${type.split("/")[1]}`);
    form.set("model", MODEL);
    let res: Response;
    try {
      res = await (deps.fetchImpl ?? fetch)(GROQ_URL, { method: "POST", headers: { authorization: `Bearer ${deps.groqKey}` }, body: form, signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new AppError("upstream_error", "Could not reach Groq to transcribe your voice.");
    }
    if (!res.ok) {
      request.log.warn({ status: res.status }, "transcription failed");
      throw new AppError("upstream_error", res.status === 429 ? "Groq's voice limit is reached for now. Try again shortly." : res.status === 401 ? "Groq rejected the saved key." : "Groq could not transcribe that recording.");
    }
    const body = (await res.json().catch(() => null)) as { text?: unknown } | null;
    return { text: typeof body?.text === "string" ? body.text.trim() : "" };
  });
}
