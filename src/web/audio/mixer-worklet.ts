declare const sampleRate: number;
declare const currentFrame: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: new (options: Options) => unknown): void;

interface Options {
  processorOptions: { bytes: ArrayBuffer };
}
type Api = { memory: WebAssembly.Memory } & Record<string, (...args: unknown[]) => number>;

/** Hands messages to the Rust mixer by export name, and its output to the browser. */
class MixerProcessor extends AudioWorkletProcessor {
  private readonly api: Api;
  private out = new Float32Array(0);

  constructor({ processorOptions: { bytes } }: Options) {
    super();
    const api = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports as unknown as Api;
    this.api = api;
    api.init?.(sampleRate);
    this.port.onmessage = ({ data: [name, ...args] }: MessageEvent<[string, ...unknown[]]>) => {
      if (name === "load") {
        const packed = args.shift() as Uint8Array;
        const at = api.reserve?.(packed.length);
        new Uint8Array(api.memory.buffer).set(packed, at);
      }
      api[name]?.(...args);
    };
  }

  process(_inputs: unknown, [output]: Float32Array[][]): boolean {
    const at = this.api.render?.(currentFrame);
    // Loading a recording can grow the memory, which detaches the old view.
    if (this.out.length === 0) this.out = new Float32Array(this.api.memory.buffer, at, 256);
    output?.[0]?.set(this.out.subarray(0, 128));
    output?.[1]?.set(this.out.subarray(128));
    return true;
  }
}

registerProcessor("choir-dio-mixer", MixerProcessor);
