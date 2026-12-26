/* global AudioWorkletProcessor, registerProcessor */
/** Hands the sound to the page in tenths of a second (1,600 samples at 16 kHz). */
class Pcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(1600);
    this.filled = 0;
  }
  process([input]) {
    const samples = input[0];
    if (!samples) return true;
    for (const s of samples) {
      this.buffer[this.filled++] = s;
      if (this.filled === this.buffer.length) {
        this.port.postMessage(this.buffer);
        this.buffer = new Float32Array(1600);
        this.filled = 0;
      }
    }
    return true;
  }
}
registerProcessor("pcm", Pcm);
