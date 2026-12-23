declare const __CHOIR_DIO_KERNEL_URL__: string;
declare const __CHOIR_DIO_WORKLET_URL__: string;
declare const __CHOIR_DIO_MIXER_URL__: string;
declare const __CHOIR_DIO_MIXER_PLAIN_URL__: string;
declare const __CHOIR_DIO_MIXER_WORKLET_URL__: string;

const RECORDINGS = "/samples/v2/";
/** Recordings decoded at once. Each is briefly held at full size. */
const DECODERS = 4;
const CHUNK = 4096; // as in dsp/mixer.rs
const BLOCK = 256;
const BLOCK_BYTES = 262;
/** The smallest module that uses a SIMD instruction: `() => v128.const 0`, dropped. */
const SIMD_PROBE = Uint8Array.of(
  ...[0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0],
  ...[10, 23, 1, 21, 0, 253, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 26, 11],
);

interface Packer {
  memory: WebAssembly.Memory;
  pcm(): number;
  encode(frames: number, first: boolean): number;
}
type Send = (event: (string | number | boolean | object | null)[], body?: string) => void;
/** Pitch in Hz, confidence, loudness, loudness of the speakers' share, time, and the clock's present. */
type Hear = (...reading: [number, number, number, number, number, number]) => void;

async function download(url: string): Promise<ArrayBuffer> {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
  return answer.arrayBuffer();
}

/** Packs a decoded recording to an eighth of its size; see dsp/mixer.rs. */
function pack(api: Packer, pcm: AudioBuffer): Uint8Array<ArrayBuffer> {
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

/** The sound device: the Rust mixer, its recordings, and the microphone. */
export class Sound {
  private ctx: AudioContext | undefined;
  private output: GainNode | undefined;
  private port: MessagePort | undefined;
  private packer: Packer | undefined;
  private starting: Promise<void> | undefined;
  private waiting: unknown[][] = [];
  private started: () => void = () => {};
  /** Recordings wait for this, however often the mixer has to be fetched. */
  private readonly ready = new Promise<void>((done) => {
    this.started = done;
  });
  private decoding: Promise<unknown>[] = Array(DECODERS).fill(this.ready);
  private turn = 0;

  private stream: MediaStream | undefined;
  /** The context the microphone is on: mostly that of the mixer. */
  private capture: AudioContext | undefined;
  private nodes: AudioNode[] = [];
  private ears: MessagePort | undefined;
  private opening = 0;

  constructor(
    private readonly send: Send,
    private readonly hear: Hear,
  ) {}

  /** Audio time, output delay, whether the browser knows that delay, whether the microphone runs. */
  clock(): [number, number, boolean, boolean] {
    const { ctx } = this;
    if (!ctx) return [0, 0, true, false];
    const delay = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
    const known = typeof ctx.outputLatency === "number";
    return [
      ctx.currentTime,
      Math.min(0.4, Math.max(0, delay)),
      known,
      this.capture?.state === "running",
    ];
  }

  private context(): AudioContext {
    if (this.ctx) return this.ctx;
    const ctx = new AudioContext();
    // Made when a song opens; the sound device stays asleep until something is played.
    void ctx.suspend().catch(() => {});
    this.output = ctx.createGain();
    this.output.gain.value = 0.92;
    this.output.connect(ctx.destination);
    this.ctx = ctx;
    this.start().catch(() => {}); // Play says so
    return ctx;
  }

  /** After a failed download, asking again tries again. */
  private start(): Promise<void> {
    this.starting ??= this.fetchMixer().catch((error) => {
      this.starting = undefined;
      throw error;
    });
    return this.starting;
  }

  private async fetchMixer(): Promise<void> {
    const ctx = this.context();
    const simd = WebAssembly.validate(SIMD_PROBE);
    const [bytes] = await Promise.all([
      download(simd ? __CHOIR_DIO_MIXER_URL__ : __CHOIR_DIO_MIXER_PLAIN_URL__),
      ctx.audioWorklet.addModule(__CHOIR_DIO_MIXER_WORKLET_URL__),
    ]);
    const { instance } = (await WebAssembly.instantiate(
      bytes,
    )) as unknown as WebAssembly.WebAssemblyInstantiatedSource;
    this.packer = instance.exports as unknown as Packer;
    // Bytes, not a compiled module: Safari does not pass modules to a worklet.
    const node = new AudioWorkletNode(ctx, "choir-dio-mixer", {
      numberOfInputs: 0,
      outputChannelCount: [2],
      processorOptions: { bytes },
    });
    node.onprocessorerror = (event) => console.error("Mixer stopped", event);
    node.connect(this.output as GainNode);
    this.port = node.port;
    for (const message of this.waiting.splice(0)) this.port.postMessage(message);
    this.started();
  }

  mix(message: unknown[]): void {
    this.context();
    if (this.port) this.port.postMessage(message);
    else this.waiting.push(message);
  }

  /** Inside a click: later the browser no longer lets sound start. */
  unlock(): void {
    void this.context()
      .resume()
      .catch(() => {});
    void this.capture?.resume().catch(() => {});
  }

  async wake(): Promise<void> {
    try {
      await Promise.all([this.context().resume(), this.start()]);
      this.send(["awake", true]);
    } catch {
      this.send(["awake", false]);
    }
  }

  async list(timbre: string): Promise<void> {
    const list = await download(`${RECORDINGS}${timbre}/manifest.json`).catch(() => undefined);
    this.send(["listed", timbre], list && new TextDecoder().decode(list));
  }

  async load(id: number, url: string, midi: number, from: number, to: number, release: number) {
    try {
      const file = await download(RECORDINGS + url);
      const line = this.turn++ % DECODERS;
      const job = (this.decoding[line] as Promise<unknown>).then(async () => {
        const pcm = await this.context().decodeAudioData(file);
        const bytes = pack(this.packer as Packer, pcm);
        // Frees the decoded copy, about 2 MB, now rather than at some later garbage collection.
        for (let ch = 0; ch < pcm.numberOfChannels; ch++)
          pcm.getChannelData(ch).buffer.transfer?.(0);
        this.port?.postMessage(["load", bytes, id, midi, from, to, release], [bytes.buffer]);
      });
      this.decoding[line] = job.catch(() => {});
      await job;
      this.send(["loaded", id, true]);
    } catch {
      this.send(["loaded", id, false]); // a neighbour or the synth covers it
    }
  }

  // The microphone.

  /** A click wakes a microphone the browser let sleep since the page opened. */
  stir(): void {
    if (this.capture && this.capture.state !== "running") this.unlock();
  }

  quiet(on: boolean): void {
    this.ears?.postMessage(on);
  }

  /** Tells the app if the browser already allows the microphone, so opening it asks nothing. */
  async allowed(): Promise<void> {
    const name = "microphone" as PermissionName;
    const state = await navigator.permissions?.query({ name }).then(
      (p) => p.state,
      () => undefined,
    );
    if (state === "denied") return;
    const named = async () => {
      const all = await navigator.mediaDevices?.enumerateDevices().catch(() => []);
      return all?.some((d) => d.kind === "audioinput" && d.label.trim());
    };
    if (state === "granted" || (await named())) this.send(["mic-allowed"]);
  }

  async devices(): Promise<void> {
    const all = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? [];
    const inputs = all.filter(
      (d) => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default",
    );
    const name = (d: MediaDeviceInfo, i: number) => d.label.trim() || `Microphone ${i + 1}`;
    this.send(["devices", inputs.map((d, i) => ({ id: d.deviceId, label: name(d, i) }))]);
  }

  close(): void {
    this.opening++;
    for (const node of this.nodes.splice(0)) node.disconnect();
    this.ears?.postMessage("stop");
    this.ears = undefined;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = undefined;
    if (this.capture !== this.ctx) void this.capture?.close().catch(() => {});
    this.capture = undefined;
  }

  async open(device: string, byHand: boolean): Promise<void> {
    this.close();
    const mine = this.opening;
    try {
      const main = this.context();
      if (byHand) this.unlock();
      // Raw sound: with echo cancellation or gain control the system turns the piano down
      // whenever the singer sings.
      const raw = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
      const ask = (more: MediaTrackConstraints) =>
        navigator.mediaDevices.getUserMedia({ audio: { ...raw, ...more } });
      const stream = await ask(device ? { deviceId: { exact: device } } : {}).catch((error) => {
        if (/Overconstrained|ConstraintNotSatisfied/.test(error?.name)) return ask({});
        throw error;
      });
      if (mine !== this.opening) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      this.stream = stream;
      const track = stream.getAudioTracks()[0];
      let source: AudioNode;
      let ctx = main;
      try {
        source = main.createMediaStreamSource(stream);
      } catch {
        // Firefox refuses a microphone whose sample rate is not that of the speakers.
        const rate = track?.getSettings().sampleRate;
        ctx = new AudioContext(rate ? { sampleRate: rate } : undefined);
        source = ctx.createMediaStreamSource(stream);
      }
      this.capture = ctx;
      const [bytes] = await Promise.all([
        download(__CHOIR_DIO_KERNEL_URL__),
        ctx.audioWorklet.addModule(__CHOIR_DIO_WORKLET_URL__),
      ]);
      if (mine !== this.opening) return;
      const ears = new AudioWorkletNode(ctx, "choir-dio-yin", {
        numberOfInputs: 2,
        outputChannelCount: [1],
        processorOptions: { bytes },
      });
      ears.port.onmessage = ({ data }: MessageEvent<Float64Array>) => {
        for (let i = 0; i < data.length && this.ears === ears.port; i += 5) {
          const [hz, sure, rms, echo, at] = data.subarray(i, i + 5);
          this.hear(
            hz as number,
            sure as number,
            rms as number,
            echo as number,
            at as number,
            ctx.currentTime,
          );
        }
      };
      source.connect(ears);
      this.nodes = [source, ears];
      this.ears = ears.port;
      // What the speakers play, so that it can be taken out of what the microphone hears.
      if (ctx === main) this.output?.connect(ears, 0, 1);
      // Its output is silence. The browser only runs what leads to the speakers.
      ears.connect(ctx.destination);
      if (ctx !== main && byHand) void ctx.resume().catch(() => {});
      this.send(["mic-on", track?.label ?? "", ctx !== main]);
    } catch (error) {
      if (mine !== this.opening) return;
      this.close();
      const { name = "", message = "" } =
        error instanceof Error || error instanceof DOMException ? error : {};
      const blocked = /notallowed|permission|denied|security/i.test(`${name} ${message}`);
      this.send(["mic-failed", blocked, byHand]);
    }
  }
}
