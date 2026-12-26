/** Sound as Whisper wants it: 16 kHz, one channel, WAV. */
export const RATE = 16_000;
/** Samples in one tenth of a second, the unit everything here is measured in. */
export const FRAME = RATE / 10;

export function toWav(samples: Float32Array): Blob {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // one channel
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((v, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 0x7fff, true));
  return new Blob([view.buffer as ArrayBuffer], { type: "audio/wav" });
}

/** A recording in any format the app can play, as WAV. whisper.cpp reads nothing else. */
export async function recordingToWav(recording: Blob): Promise<Blob> {
  const audio = new OfflineAudioContext(1, 1, RATE);
  const sound = await audio.decodeAudioData(await recording.arrayBuffer());
  return toWav(sound.getChannelData(0));
}

export const toDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("The recording could not be read."));
    reader.readAsDataURL(blob);
  });

export const loudness = (samples: Float32Array) => Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);

const LOUD = 0.008;
const LEAD_IN = 3;
/** In tenths of a second: a pause ends a piece once it is long enough to give Whisper some context. */
const GOOD_LENGTH = 50;
const SHORT_PAUSE = 8;
const LONG_PAUSE = 20;
const MAX_LENGTH = 300;
const MIN_LOUD = 3;

/** Cuts sound into pieces of speech at the pauses, leaving out silence. */
export class Segmenter {
  private frames: Float32Array[] = [];
  private levels: number[] = [];
  private at = 0;

  constructor(private readonly emit: (samples: Float32Array, atMs: number) => void) {}

  push(frame: Float32Array): void {
    this.frames.push(frame);
    this.levels.push(loudness(frame));
    this.at++;
    const spoke = this.levels.findLastIndex((v) => v > LOUD);
    if (spoke < 0) return this.keepLast(LEAD_IN);
    const quiet = this.levels.length - 1 - spoke;
    if (quiet >= LONG_PAUSE || (quiet >= SHORT_PAUSE && this.levels.length >= GOOD_LENGTH)) this.cut(this.levels.length);
    else if (this.levels.length >= MAX_LENGTH) {
      // Nobody paused, so cut where it was quietest lately.
      const from = MAX_LENGTH - 100;
      const recent = this.levels.slice(from);
      this.cut(from + recent.indexOf(Math.min(...recent)) + 1);
    }
  }

  flush(): void {
    if (this.frames.length) this.cut(this.frames.length);
  }

  private cut(count: number): void {
    const startedAt = (this.at - this.frames.length) * 100;
    const piece = this.frames.splice(0, count);
    const loud = this.levels.splice(0, count).filter((v) => v > LOUD).length;
    if (loud < MIN_LOUD) return;
    const samples = new Float32Array(piece.reduce((n, f) => n + f.length, 0));
    piece.reduce((at, f) => (samples.set(f, at), at + f.length), 0);
    this.emit(samples, startedAt);
  }

  private keepLast(count: number): void {
    const extra = Math.max(0, this.frames.length - count);
    this.frames.splice(0, extra);
    this.levels.splice(0, extra);
  }
}
