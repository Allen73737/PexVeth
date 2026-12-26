import { expect, it } from "vitest";
import { FRAME, Segmenter, toWav } from "./audio";

const frame = (level: number) => new Float32Array(FRAME).fill(level);
function run(levels: [level: number, tenths: number][], flush = true) {
  const pieces: [at: number, tenths: number][] = [];
  const s = new Segmenter((samples, at) => pieces.push([at, samples.length / FRAME]));
  for (const [level, n] of levels) for (let i = 0; i < n; i++) s.push(frame(level));
  if (flush) s.flush();
  return pieces;
}

it("cuts speech at the pauses, with its time, and leaves out silence and clicks", () => {
  // Ten quiet seconds, a sentence, a long pause, one click, and a last word.
  expect(run([[0, 100], [0.1, 20], [0, 50], [0.2, 1], [0, 40], [0.1, 10]])).toEqual([[9_700, 43], [20_800, 13]]);
  expect(run([[0, 600]])).toEqual([]);
  // A short breath doesn't cut a short sentence, but does end a long one.
  expect(run([[0.1, 20], [0, 10], [0.1, 40], [0, 10], [0.1, 10]])).toEqual([[0, 78], [7_800, 12]]);
});

it("cuts endless talking where it is quietest, losing nothing", () => {
  const pieces = run([[0.2, 250], [0.05, 1], [0.2, 249]]);
  expect(pieces).toEqual([[0, 251], [25_100, 249]]);
});

it("writes a WAV that says what it is", async () => {
  const bytes = await new Promise<DataView>((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(new DataView(r.result as ArrayBuffer));
    r.readAsArrayBuffer(toWav(new Float32Array([0, 1, -1, 2])));
  });
  expect(bytes.byteLength).toBe(52);
  expect([bytes.getUint32(24, true), bytes.getUint32(40, true)]).toEqual([16_000, 8]);
  expect([0, 1, 2, 3].map((i) => bytes.getInt16(44 + i * 2, true))).toEqual([0, 32767, -32767, 32767]);
});
