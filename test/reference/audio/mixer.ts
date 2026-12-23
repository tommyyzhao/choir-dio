import type { SampleManifestEntry } from "../../../src/shared/player-contracts.js";

declare const __CHOIR_DIO_MIXER_URL__: string;
declare const __CHOIR_DIO_MIXER_PLAIN_URL__: string;
declare const __CHOIR_DIO_MIXER_WORKLET_URL__: string;

/** Stand-in tones the mixer makes itself, for notes whose recording is late. */
export const SYNTH = { piano: -1, organ: -2 } as const;
/** Mixer lines after the four voices and the instrument's own notes. */
export const CADENCE_LINE = 5;
export const CUE_LINE = 6;
const SEND_LINE = 7;

const CHUNK = 4096; // as in dsp/mixer.rs
const BLOCK = 256;
const BLOCK_BYTES = 262;

interface Packer {
  memory: WebAssembly.Memory;
  pcm(): number;
  encode(frames: number, first: boolean): number;
}

/** Packs a decoded recording to an eighth of its size; see dsp/mixer.rs. */
export function pack(api: Packer, pcm: AudioBuffer): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(Math.ceil(pcm.length / BLOCK) * BLOCK_BYTES);
  for (let at = 0, to = 0; at < pcm.length; at += CHUNK) {
    const frames = Math.min(CHUNK, pcm.length - at);
    for (const ch of [0, 1]) {
      const into = new Float32Array(api.memory.buffer, api.pcm() + ch * CHUNK * 4, frames);
      pcm.copyFromChannel(into, Math.min(ch, pcm.numberOfChannels - 1), at);
    }
    const from = api.encode(frames, at === 0);
    const size = Math.ceil(frames / BLOCK) * BLOCK_BYTES;
    bytes.set(new Uint8Array(api.memory.buffer, from, size), to);
    to += size;
  }
  return bytes;
}

const BUILT = typeof __CHOIR_DIO_MIXER_URL__ === "string";
const WASM_URL = BUILT ? __CHOIR_DIO_MIXER_URL__ : new URL("./mixer.wasm", import.meta.url).href;
/** For browsers without SIMD, such as iPads before iOS 16.4. */
const PLAIN_URL = BUILT
  ? __CHOIR_DIO_MIXER_PLAIN_URL__
  : new URL("./mixer-plain.wasm", import.meta.url).href;
/** The smallest module that uses a SIMD instruction: `() => v128.const 0`, dropped. */
const SIMD_PROBE = Uint8Array.of(
  ...[0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0],
  ...[10, 23, 1, 21, 0, 253, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 26, 11],
);
const WORKLET_URL = BUILT
  ? __CHOIR_DIO_MIXER_WORKLET_URL__
  : new URL("./mixer-worklet.ts", import.meta.url).href;

/** The Rust mixer on the audio thread. Calls made before it is ready are kept in order. */
export class Mixer {
  readonly output: GainNode;
  private starting: Promise<void> | null = null;
  private waiting: [message: unknown[], transfer?: Transferable[]][] = [];
  private port: MessagePort | null = null;
  private packer: Packer | null = null;
  private lastId = 0;

  constructor(private readonly ctx: AudioContext) {
    this.output = ctx.createGain();
    this.output.gain.value = 0.92;
    this.output.connect(ctx.destination);
    this.ready.catch(() => {}); // reported by whoever plays
  }

  /** After a failed download, asking again tries again. */
  get ready(): Promise<void> {
    this.starting ??= this.start().catch((error) => {
      this.starting = null;
      throw error;
    });
    return this.starting;
  }

  private send(message: unknown[], transfer: Transferable[] = []): void {
    if (this.port) this.port.postMessage(message, transfer);
    else this.waiting.push([message, transfer]);
  }

  private async start(): Promise<void> {
    const [response] = await Promise.all([
      fetch(WebAssembly.validate(SIMD_PROBE) ? WASM_URL : PLAIN_URL),
      this.ctx.audioWorklet.addModule(WORKLET_URL),
    ]);
    if (!response.ok) throw new Error(`Mixer download failed: ${response.status}`);
    const bytes = await response.arrayBuffer();
    this.packer = new WebAssembly.Instance(await WebAssembly.compile(bytes))
      .exports as unknown as Packer;
    // Bytes, not a compiled module: Safari does not pass modules to a worklet.
    const node = new AudioWorkletNode(this.ctx, "choir-dio-mixer", {
      numberOfInputs: 0,
      outputChannelCount: [2],
      processorOptions: { bytes },
    });
    node.onprocessorerror = (event) => console.error("Mixer stopped", event);
    node.connect(this.output);
    this.port = node.port;
    for (const args of this.waiting.splice(0)) this.send(...args);
  }

  /** Decodes and packs one recording, and returns its id for `note`. */
  async add(file: ArrayBuffer, { midi, loop, releaseAt }: SampleManifestEntry): Promise<number> {
    await this.ready;
    const pcm = await this.ctx.decodeAudioData(file);
    const bytes = pack(this.packer as Packer, pcm);
    // Frees the decoded copy, about 2 MB, now rather than at some later garbage collection.
    for (let ch = 0; ch < pcm.numberOfChannels; ch++) pcm.getChannelData(ch).buffer.transfer?.(0);
    const id = ++this.lastId;
    this.send(["load", bytes, id, midi, loop?.[0] ?? 0, loop?.[1] ?? 0, releaseAt], [bytes.buffer]);
    return id;
  }

  /** Notes already playing keep the recording until they end. */
  drop(id: number): void {
    this.send(["unload", id]);
  }

  note(id: number, line: number, midi: number, startSec: number, sec: number, gain: number): void {
    this.send(["note", id, line, midi, startSec, sec, gain]);
  }

  click(whenSec: number, accented: boolean): void {
    this.send(["click_at", whenSec, accented]);
  }

  gain(line: number, level: number): void {
    this.send(["gain", line, level]);
  }

  reverb(level: number): void {
    this.gain(SEND_LINE, level);
  }

  /** Fades what sounds within 25 ms and forgets what was scheduled. */
  stop(): void {
    this.send(["stop"]);
  }
}
