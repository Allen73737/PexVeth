/**
 * Records a meeting: your microphone, and what the PC plays if you share it. Speech is cut at the
 * pauses and sent to the engine piece by piece, so the transcript grows while you talk and a crash
 * loses seconds, not the meeting. Lives outside the page, so it goes on while you use the rest of
 * the app (the status bar shows it).
 */
import { create } from "zustand";
import { API_PATHS, MeetingResponseSchema, type MeetingLine } from "@pexveth/api-contracts";
import { ApiError } from "../../services/api";
import { FRAME, loudness, RATE, Segmenter, toDataUrl, toWav } from "../../services/audio";
import { notify } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";

type Who = MeetingLine["who"];
interface Piece {
  samples: Float32Array;
  at: number;
  who: Who;
}

interface RecorderState {
  /** The meeting being recorded, or whose last words are still being written down. */
  id: string | null;
  phase: "off" | "starting" | "recording" | "finishing";
  startedAt: number;
  /** Whether what the PC plays is recorded too. */
  pcSound: boolean;
  /** How loud the microphone is now, 0–1: shows that it hears you. */
  level: number;
  waiting: number;
  /** Why pieces aren't getting through. They are kept and tried again. */
  problem: string | null;
  /** Counts the pieces written down, so the open page knows to look. */
  heard: number;
}
const OFF: RecorderState = { id: null, phase: "off", startedAt: 0, pcSound: false, level: 0, waiting: 0, problem: null, heard: 0 };
export const useRecorder = create<RecorderState>()(() => OFF);

const RETRY_MS = 10_000;
/** About an hour of talking held in memory while Whisper can't be reached. */
const MAX_WAITING = 240;
const PIECE_TIMEOUT_MS = 200_000;

let streams: MediaStream[] = [];
let contexts: AudioContext[] = [];
let segmenters: Segmenter[] = [];
let queue: Piece[] = [];
let sending = false;
let wake: (() => void) | null = null;

export const meetingPath = (path: string, id: string) => path.replace(":meetingId", encodeURIComponent(id));

export async function startMeeting(title: string, withPcSound: boolean): Promise<string | null> {
  if (useRecorder.getState().phase !== "off") return null;
  useRecorder.setState({ ...OFF, phase: "starting" });
  try {
    // Asked for first, so that saying no leaves no empty meeting behind.
    const pc = withPcSound ? await pcSound() : null;
    if (pc) streams.push(pc);
    const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    streams.push(mic);
    const { meeting } = MeetingResponseSchema.parse(await sessionActions.request(API_PATHS.meetings, { method: "POST", body: { title } }));
    await listen(mic, "me", (level) => useRecorder.setState({ level }));
    if (pc) await listen(pc, "them");
    mic.getAudioTracks()[0]?.addEventListener("ended", () => {
      if (useRecorder.getState().phase !== "recording") return;
      notify({ tone: "error", title: "The microphone was disconnected", description: "The recording stopped. What was said until then is kept." });
      void stopMeeting();
    });
    pc?.getAudioTracks()[0]?.addEventListener("ended", () => {
      if (useRecorder.getState().phase !== "recording") return;
      useRecorder.setState({ pcSound: false });
      notify({ tone: "warning", title: "The PC's sound is no longer recorded", description: "Your microphone still is." });
    });
    useRecorder.setState({ id: meeting.id, phase: "recording", startedAt: Date.now(), pcSound: !!pc });
    return meeting.id;
  } catch (err) {
    await release();
    useRecorder.setState(OFF);
    const name = err instanceof DOMException ? err.name : "";
    notify({
      tone: "error",
      title: "The recording didn't start",
      description: name === "NotAllowedError" ? "PexVeth wasn't given access to the sound." : name === "NotFoundError" ? "No microphone was found." : err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/** Windows only shares sound together with a screen; the picture is never looked at. */
async function pcSound(): Promise<MediaStream> {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 1 }, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, systemAudio: "include" } as DisplayMediaStreamOptions);
  if (!stream.getAudioTracks().length) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error("The screen was shared without its sound. Choose “Entire screen” and turn on “Also share system audio”.");
  }
  // Stopping it could end the sound as well.
  for (const t of stream.getVideoTracks()) t.enabled = false;
  return stream;
}

async function listen(stream: MediaStream, who: Who, onLevel?: (level: number) => void): Promise<void> {
  const context = new AudioContext({ sampleRate: RATE });
  contexts.push(context);
  await context.audioWorklet.addModule("/pcm-worklet.js");
  const segmenter = new Segmenter((samples, at) => {
    queue.push({ samples, at, who });
    void send();
  });
  segmenters.push(segmenter);
  const node = new AudioWorkletNode(context, "pcm", { channelCount: 1, channelCountMode: "explicit" });
  node.port.onmessage = (e: MessageEvent<Float32Array>) => {
    if (e.data.length !== FRAME) return;
    segmenter.push(e.data);
    onLevel?.(loudness(e.data));
  };
  // Silent, but a node that leads nowhere may not be run.
  context.createMediaStreamSource(stream).connect(node).connect(context.destination);
}

/** Pieces go one at a time: a PC turns speech into text no faster by being asked twice. */
async function send(): Promise<void> {
  useRecorder.setState({ waiting: queue.length });
  if (queue.length > MAX_WAITING && useRecorder.getState().phase === "recording") {
    notify({ tone: "error", title: "The recording stopped", description: "Speech hasn't been turned into text for too long. What is waiting is kept and tried again." });
    void stopMeeting();
  }
  if (sending) return;
  sending = true;
  while (queue.length) {
    const { id } = useRecorder.getState();
    if (!id) break;
    const piece = queue[0]!;
    try {
      await sessionActions.request(meetingPath(API_PATHS.meetingAudio, id), { method: "POST", body: { audio: await toDataUrl(toWav(piece.samples)), at: piece.at, who: piece.who }, timeoutMs: PIECE_TIMEOUT_MS });
      queue.shift();
      useRecorder.setState((s) => ({ waiting: queue.length, problem: null, heard: s.heard + 1 }));
    } catch (err) {
      if (err instanceof ApiError && (err.code === "not_found" || err.code === "conflict")) {
        // Deleted meanwhile, or full: trying again can't help.
        queue = [];
        useRecorder.setState({ waiting: 0 });
        notify({ tone: "error", title: "The recording stopped", description: err.message });
        void stopMeeting();
        break;
      }
      useRecorder.setState({ problem: err instanceof Error ? err.message : String(err) });
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, RETRY_MS);
        wake = () => (clearTimeout(timer), resolve());
      });
      wake = null;
    }
  }
  sending = false;
  finished();
}

export async function stopMeeting(): Promise<void> {
  if (useRecorder.getState().phase !== "recording") return;
  useRecorder.setState({ phase: "finishing", level: 0, pcSound: false });
  for (const s of segmenters) s.flush();
  await release();
  finished();
}

/** Tries the waiting pieces now instead of in a few seconds. */
export const retryNow = () => wake?.();

/** Gives up on what couldn't be written down. */
export function discardWaiting(): void {
  queue = [];
  useRecorder.setState({ waiting: 0, problem: null });
  wake?.();
  finished();
}

function finished(): void {
  if (useRecorder.getState().phase === "finishing" && !queue.length) useRecorder.setState((s) => ({ ...OFF, heard: s.heard + 1 }));
}

async function release(): Promise<void> {
  for (const s of streams) for (const t of s.getTracks()) t.stop();
  const open = contexts;
  streams = [];
  contexts = [];
  segmenters = [];
  await Promise.all(open.map((c) => c.close().catch(() => undefined)));
}
