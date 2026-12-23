/** One private, fixed-size memory per worklet. Construction never runs inside process(). */
export function instantiateKernel(module: WebAssembly.Module | undefined, rate: number) {
  if (!module || (rate !== 44100 && rate !== 48000)) return null;
  try {
    const api = new WebAssembly.Instance(module).exports as unknown as {
      memory: WebAssembly.Memory;
      abi_version(): number;
      init(rate: number): number;
      played(): number;
      quiet(on: boolean): void;
      result(): number;
      push(): number;
    };
    if (api.abi_version() !== 2 || api.memory.buffer.byteLength !== 196608) return null;
    const ptr = api.init(rate);
    if (!ptr || typeof api.push !== "function") return null;
    return {
      input: new Float32Array(api.memory.buffer, ptr, 128),
      played: new Float32Array(api.memory.buffer, api.played(), 128),
      out: new Float64Array(api.memory.buffer, api.result(), 4),
      quiet: api.quiet,
      push: api.push,
    };
  } catch {
    return null;
  }
}
