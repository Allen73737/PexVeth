/**
 * Talking with the assistant: record until you stop speaking, transcribe (Groq, with the user's
 * key), send, read the reply aloud with a Windows voice, then listen again. Say nothing for a few
 * seconds and it ends.
 */
import { create } from "zustand";
import { API_PATHS, TranscribeResponseSchema } from "@pexveth/api-contracts";
import { sessionActions } from "../../stores/session";
import { notify } from "../../stores/notifications";

export type VoicePhase = "off" | "listening" | "transcribing" | "waiting" | "speaking";
export const useVoice = create<{ phase: VoicePhase }>()(() => ({ phase: "off" }));

const TICK_MS = 100;
const LOUD = 0.015;
const PAUSE_MS = 1_300;
const GIVE_UP_MS = 6_000;
const MAX_MS = 60_000;

/** Whether to keep recording, given the loudness (0–1) of every tick so far. */
export function listenState(levels: number[]): "wait" | "done" | "silent" {
  // Two loud ticks, so a click or a bump does not count as speech.
  const first = levels.findIndex((v, i) => v > LOUD && (levels[i + 1] ?? 0) > LOUD);
  if (first < 0) return levels.length * TICK_MS >= GIVE_UP_MS ? "silent" : "wait";
  const quiet = levels.length - 1 - levels.findLastIndex((v) => v > LOUD);
  return quiet * TICK_MS >= PAUSE_MS || levels.length * TICK_MS >= MAX_MS ? "done" : "wait";
}

/** Reply text as it should be spoken: no code, links or Markdown marks. */
export function speakable(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?(```|$)/g, " (code is on screen) ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+\.|>)\s+/gm, "")
    .replace(/[*_`~|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1_500);
}

async function record(signal: AbortSignal): Promise<Blob | null> {
  const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const audio = new AudioContext();
  try {
    const meter = audio.createAnalyser();
    audio.createMediaStreamSource(mic).connect(meter);
    const samples = new Float32Array(meter.fftSize);
    const recorder = new MediaRecorder(mic, { mimeType: "audio/webm;codecs=opus", audioBitsPerSecond: 32_000 });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => chunks.push(e.data);
    recorder.start();
    const levels: number[] = [];
    let state = listenState(levels);
    while (state === "wait" && !signal.aborted) {
      await new Promise((r) => setTimeout(r, TICK_MS));
      meter.getFloatTimeDomainData(samples);
      levels.push(Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length));
      state = listenState(levels);
    }
    const finished = new Promise((r) => (recorder.onstop = r));
    recorder.stop();
    await finished;
    return state === "done" && !signal.aborted ? new Blob(chunks, { type: "audio/webm;codecs=opus" }) : null;
  } finally {
    mic.getTracks().forEach((t) => t.stop());
    await audio.close();
  }
}

async function transcribe(recording: Blob): Promise<string> {
  const audio = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("The recording could not be read."));
    reader.readAsDataURL(recording);
  });
  return TranscribeResponseSchema.parse(await sessionActions.request(API_PATHS.voiceTranscribe, { method: "POST", body: { audio } })).text;
}

function speak(text: string, signal: AbortSignal): Promise<void> {
  const say = speakable(text);
  if (!say || signal.aborted || !("speechSynthesis" in window)) return Promise.resolve();
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(say);
    // Only voices that run on this PC, so replies are not sent to another service.
    const local = speechSynthesis.getVoices().filter((v) => v.localService);
    u.voice = local.find((v) => v.lang === navigator.language) ?? local.find((v) => v.lang.startsWith(navigator.language.slice(0, 2))) ?? local[0] ?? null;
    u.onend = u.onerror = () => resolve();
    signal.addEventListener("abort", () => (speechSynthesis.cancel(), resolve()), { once: true });
    speechSynthesis.speak(u);
  });
}

let session: AbortController | null = null;

export function stopVoice(): void {
  session?.abort();
}

/** Runs a spoken conversation. `send` delivers one message and resolves with the reply's text. */
export async function startVoice(send: (text: string) => Promise<string>): Promise<void> {
  if (session) return;
  session = new AbortController();
  const { signal } = session;
  const phase = (p: VoicePhase) => useVoice.setState({ phase: p });
  try {
    while (!signal.aborted) {
      phase("listening");
      const recording = await record(signal);
      if (!recording) break;
      phase("transcribing");
      const text = await transcribe(recording);
      if (signal.aborted) break;
      if (!text) continue;
      phase("waiting");
      const reply = await send(text);
      phase("speaking");
      await speak(reply, signal);
    }
  } catch (err) {
    const denied = err instanceof DOMException && err.name === "NotAllowedError";
    const missing = err instanceof DOMException && err.name === "NotFoundError";
    notify({
      tone: "error",
      title: "Voice stopped",
      description: denied ? "PexVeth isn't allowed to use the microphone." : missing ? "No microphone was found." : err instanceof Error ? err.message : String(err),
    });
  } finally {
    session = null;
    phase("off");
  }
}
