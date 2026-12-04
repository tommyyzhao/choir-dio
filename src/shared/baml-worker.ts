import * as sdk from "../gen/baml-web/baml_sdk/index.js";
import {
  type BamlGeneratedSdkShape,
  type BamlRuntime,
  createBamlRuntime,
  type SongScore as SharedSongScore,
} from "./baml.js";

// Compile-time structural drift guard between shared types and generated BAML SDK types.
type AssertAssignable<To, _From extends To> = true;
type _VerifySongScoreMatches = AssertAssignable<SharedSongScore, sdk.SongScore>;
type _VerifySdkMatches = AssertAssignable<BamlGeneratedSdkShape, typeof sdk>;

/**
 * BAML runtime adapter for Cloudflare Workers (`workerd` WASM build) and browsers.
 */
export const bamlWorker: BamlRuntime = createBamlRuntime(sdk as unknown as BamlGeneratedSdkShape);

export type * from "./baml.js";
