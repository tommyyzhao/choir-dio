type Api = { memory: WebAssembly.Memory } & Record<string, (...args: unknown[]) => number>;

/** Hands messages to the Rust mixer by export name, and its output to the browser. */
class MixerProcessor extends AudioWorkletProcessor {
  private readonly api: Api;
  private left = new Float32Array(0);
  private right = new Float32Array(0);

  constructor({ processorOptions: { bytes } }: WorkletOptions) {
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
    const at = this.api.render?.(currentFrame) ?? 0;
    // Loading a recording can grow the memory, which detaches the old view.
    if (!this.left.length) {
      const { buffer } = this.api.memory;
      this.left = new Float32Array(buffer, at, 128);
      this.right = new Float32Array(buffer, at + 128 * Float32Array.BYTES_PER_ELEMENT, 128);
    }
    output?.[0]?.set(this.left);
    output?.[1]?.set(this.right);
    return true;
  }
}

registerProcessor("choir-dio-mixer", MixerProcessor);
