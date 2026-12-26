import type { VoiceState } from "@pexveth/api-contracts";
import type { Config } from "../../core/config";
import { AppError } from "../../core/errors";

const GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
const GROQ_MODEL = "whisper-large-v3-turbo";
const LOOK_TTL_MS = 15_000;
/** A PC without a graphics card can need longer than the speech itself lasted. */
const LOCAL_TIMEOUT_MS = 180_000;
const CLOUD_TIMEOUT_MS = 30_000;

const NOWHERE = "Turning speech into text needs a Whisper server on this PC, or a Groq key in Settings, Providers and keys. Windows' own dictation (Win+H) also works in the message box.";

type Local = { kind: "whisper.cpp" } | { kind: "openai"; model: string };

/** What Whisper writes when nobody speaks. */
const NOISE = /^(\s*[[(*♪][^\])*♪]*[\])*♪]\s*)*$/;

/**
 * Speech to text (D-052). A Whisper server on this PC is used whenever one is running, so the user's
 * voice stays here; otherwise Groq, with the user's key. If the local one fails, that is an error and
 * not a reason to send the recording to Groq after all.
 */
export class Transcriber {
  private seen: { at: number; local: Local | null } | null = null;

  constructor(
    private readonly config: Pick<Config, "LOCAL_PROVIDERS" | "WHISPER_BASE_URL" | "GROQ_API_KEY">,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async state(): Promise<VoiceState> {
    return { uses: (await this.local()) ? "local" : this.config.GROQ_API_KEY ? "groq" : null };
  }

  /** Says what is missing before anything is recorded for nothing. */
  async requireReady(): Promise<void> {
    if (!(await this.state()).uses) throw new AppError("unavailable", NOWHERE);
  }

  async transcribe(dataUrl: string): Promise<string> {
    const type = dataUrl.slice(5, dataUrl.indexOf(";"));
    const file = new Blob([Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64")], { type });
    const name = `speech.${type.split("/")[1]}`;
    const local = await this.local();
    if (local) return this.send(local, file, name);
    const key = this.config.GROQ_API_KEY;
    if (!key) throw new AppError("unavailable", NOWHERE);
    const form = new FormData();
    form.set("file", file, name);
    form.set("model", GROQ_MODEL);
    const res = await this.fetchImpl(GROQ_URL, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(CLOUD_TIMEOUT_MS) }).catch(() => {
      throw new AppError("upstream_error", "Could not reach Groq to transcribe your voice.");
    });
    if (res.status === 429) throw new AppError("rate_limited", "Groq's voice limit is reached for now. Try again shortly.");
    if (!res.ok) throw new AppError("upstream_error", res.status === 401 ? "Groq rejected the saved key." : "Groq could not transcribe that recording.");
    return textOf(await res.json().catch(() => null));
  }

  private base(): string {
    return this.config.WHISPER_BASE_URL.replace(/\/+$/, "");
  }

  private async send(local: Local, file: Blob, name: string): Promise<string> {
    const form = new FormData();
    form.set("file", file, name);
    form.set("response_format", "json");
    if (local.kind === "openai") form.set("model", local.model);
    // whisper.cpp takes everything for English unless it is told to listen for the language.
    else form.set("language", "auto");
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base()}${local.kind === "openai" ? "/v1/audio/transcriptions" : "/inference"}`, { method: "POST", body: form, signal: AbortSignal.timeout(LOCAL_TIMEOUT_MS) });
    } catch (err) {
      this.seen = null;
      throw new AppError("upstream_error", err instanceof Error && err.name === "TimeoutError" ? "Whisper on this PC took too long. A smaller model is quicker." : "Whisper on this PC stopped answering.");
    }
    if (!res.ok) throw new AppError("upstream_error", "Whisper on this PC could not transcribe that recording.");
    return textOf(await res.json().catch(() => null));
  }

  /** Recognised by what it says about itself: other programs like this port too, and mustn't be sent recordings. */
  private async local(): Promise<Local | null> {
    if (!this.config.LOCAL_PROVIDERS) return null;
    if (this.seen && Date.now() - this.seen.at < LOOK_TTL_MS) return this.seen.local;
    const get = (path: string) => this.fetchImpl(`${this.base()}${path}`, { signal: AbortSignal.timeout(1_500) }).then((r) => (r.ok ? r : null), () => null);
    const [models, home] = await Promise.all([get("/v1/models"), get("/")]);
    const list = ((await models?.json().catch(() => null)) as { data?: { id?: unknown }[] } | null)?.data;
    const model = Array.isArray(list) ? list.map((m) => m?.id).find((id): id is string => typeof id === "string" && /whisper|parakeet/i.test(id)) : undefined;
    const isWhisperCpp = !model && /whisper\.cpp/i.test((await home?.text().catch(() => "")) ?? "");
    const local: Local | null = model ? { kind: "openai", model } : isWhisperCpp ? { kind: "whisper.cpp" } : null;
    this.seen = { at: Date.now(), local };
    return local;
  }
}

function textOf(body: unknown): string {
  const text = body && typeof body === "object" && "text" in body && typeof body.text === "string" ? body.text.replace(/\s+/g, " ").trim() : "";
  return NOISE.test(text) ? "" : text;
}
