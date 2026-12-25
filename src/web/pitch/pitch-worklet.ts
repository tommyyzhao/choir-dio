interface Kernel {
  memory: WebAssembly.Memory;
  init(rate: number): number;
  played(): number;
  result(): number;
  quiet(on: boolean): void;
  push(): number;
}

/** Half a window, and the 32 samples the echo filter needs. */
const DELAY = 1056;
const SILENCE = new Float32Array(128);
/** Two readings a message halve the work of the page. */
const BATCH = 10;

/** Gives the microphone and what the speakers play to the pitch detector in rust/yin/lib.rs. */
class PitchProcessor extends AudioWorkletProcessor {
  private readonly kernel: Kernel;
  private readonly rate: number;
  private readonly mic: Float32Array;
  private readonly played: Float32Array;
  private readonly out: Float64Array;
  private readonly batch: number[] = [];
  private filled = 0;
  /** Where the next sample is in the coming block; only whole numbers unless rates differ. */
  private next = 0;
  private lastMic = 0;
  private lastSent = 0;
  private running = true;

  constructor({ processorOptions: { bytes } }: WorkletOptions) {
    super();
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes));
    const kernel = exports as unknown as Kernel;
    this.kernel = kernel;
    // The detector knows two rates. Any other is converted.
    this.rate = sampleRate === 44100 ? 44100 : 48000;
    const { buffer } = kernel.memory;
    this.mic = new Float32Array(buffer, kernel.init(this.rate), 128);
    this.played = new Float32Array(buffer, kernel.played(), 128);
    this.out = new Float64Array(buffer, kernel.result(), 4);
    this.port.onmessage = ({ data }: MessageEvent<boolean | "stop">) => {
      if (data === "stop") this.running = false;
      else kernel.quiet(data);
    };
  }

  process([voice = [], speakers = []]: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0]?.[0];
    const [left, right = left] = speakers;
    let mic = loudest(voice) ?? out ?? SILENCE;
    if (!mic.length) mic = SILENCE;
    const { length } = mic;
    const step = sampleRate / this.rate;
    let at = this.next;
    // Between samples `i` and `i + 1`; -1 is the last one of the block before.
    for (; at <= length - 1; at += step) {
      const i = Math.floor(at);
      const share = at - i;
      let heard = i < 0 ? this.lastMic : (mic[i] as number);
      let sent = i < 0 ? this.lastSent : mono(left, right, i);
      if (share > 0) {
        heard += ((mic[i + 1] as number) - heard) * share;
        sent += (mono(left, right, i + 1) - sent) * share;
      }
      this.mic[this.filled] = heard;
      this.played[this.filled] = sent;
      if (++this.filled < 128) continue;
      this.filled = 0;
      if (!this.kernel.push()) continue;
      const { out: r, batch } = this;
      // Without a second input nobody knows how loud the speakers are.
      const echo = left ? (r[3] as number) : -1;
      const time = (currentFrame + at + 1) / sampleRate - DELAY / this.rate;
      batch.push(r[0] as number, r[1] as number, r[2] as number, echo, time);
      if (batch.length === BATCH) this.port.postMessage(Float64Array.from(batch.splice(0)));
    }
    this.next = at - length;
    this.lastMic = mic[length - 1] as number;
    this.lastSent = mono(left, right, length - 1);
    return this.running;
  }
}

const mono = (left: Float32Array | undefined, right: Float32Array | undefined, i: number) =>
  left && right ? ((left[i] as number) + (right[i] as number)) / 2 : 0;

/** A sound card may carry the microphone on its second channel. */
function loudest(channels: Float32Array[]): Float32Array | undefined {
  if (channels.length < 2) return channels[0];
  const energy = (c: Float32Array) => {
    let sum = 0;
    for (let i = 0; i < c.length; i += 4) sum += (c[i] as number) ** 2;
    return sum;
  };
  return channels.reduce((a, b) => (energy(b) > energy(a) ? b : a));
}

registerProcessor("choir-dio-yin", PitchProcessor);
