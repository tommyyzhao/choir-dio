import { readFileSync } from "node:fs";
import type { SongScore, ValidationReport } from "../src/shared/types.js";

const file = new URL("rules.wasm", import.meta.url).pathname;
const wasm = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(file)))
  .exports as unknown as {
  memory: WebAssembly.Memory;
  reserve(bytes: number): number;
  run(): number;
  output(): number;
};

/** Checks a song against the rules in `rust/rules/src/validate.rs`. Throws if it is not a song at all. */
export function validate(song: SongScore): ValidationReport {
  const input = new TextEncoder().encode(JSON.stringify(song));
  const at = wasm.reserve(input.length); // can grow the memory, so before looking at it
  new Uint8Array(wasm.memory.buffer, at, input.length).set(input);
  const length = wasm.run();
  const text = new TextDecoder().decode(
    new Uint8Array(wasm.memory.buffer, wasm.output(), Math.abs(length)),
  );
  if (length < 0) throw new Error(text);
  return JSON.parse(text);
}
