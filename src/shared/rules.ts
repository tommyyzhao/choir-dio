import type {
  HomePulse,
  PartPracticeCount,
  Phrase,
  PracticeRunInput,
  RecapSummary,
  SongScore,
  SongSummary,
  ValidationReport,
} from "./baml.js";

/** The rules of `rust/src`, called with JSON. `test/rules.node.test.ts` checks them against BAML. */
export function createRules(module: WebAssembly.Module) {
  const wasm = new WebAssembly.Instance(module).exports as {
    memory: WebAssembly.Memory;
    reserve(bytes: number): number;
    run(): number;
    output(): number;
  };
  const call = <T>(name: string, ...args: unknown[]): T => {
    const input = new TextEncoder().encode(
      JSON.stringify({ [name]: args.length === 1 ? args[0] : args }),
    );
    const at = wasm.reserve(input.length);
    new Uint8Array(wasm.memory.buffer, at, input.length).set(input);
    const length = wasm.run();
    const text = new TextDecoder().decode(
      new Uint8Array(wasm.memory.buffer, wasm.output(), Math.abs(length)),
    );
    if (length < 0) throw new Error(`rules.${name}: ${text}`);
    return JSON.parse(text);
  };
  return {
    validateSongScore: (score: SongScore) => call<ValidationReport>("validate", score),
    summarizeSong: (score: SongScore, r2Key: string | null, version: number) =>
      call<SongSummary>("summarize", score, r2Key, version),
    cents: (hz: number, targetMidi: number) => call<number>("cents", hz, targetMidi),
    computeRecap: (run: PracticeRunInput, phrases: Phrase[], previousBestPct: number | null) =>
      call<RecapSummary>("recap", run, phrases, previousBestPct),
    homePulse: (slug: string, label: string, counts: PartPracticeCount[]) =>
      call<HomePulse>("pulse", slug, label, counts),
    searchSongs: (songs: SongSummary[], query: string) =>
      call<SongSummary[]>("search", songs, query),
  };
}
