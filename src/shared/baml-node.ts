import * as sdk from "../gen/baml-node/baml_sdk/index.js";
import {
  type BamlGeneratedSdkShape,
  type BamlIngestRuntime,
  createBamlRuntime,
  type SongScore as SharedSongScore,
} from "./baml.js";

type AssertAssignable<To, _From extends To> = true;
type _VerifySongScoreMatches = AssertAssignable<SharedSongScore, sdk.SongScore>;
type _VerifySdkMatches = AssertAssignable<BamlGeneratedSdkShape, typeof sdk>;

const baseRuntime = createBamlRuntime(sdk as unknown as BamlGeneratedSdkShape);

/**
 * BAML runtime adapter for Node CLI (`choir-ingest`) and Node test suites using native N-API.
 */
export const bamlNode: BamlIngestRuntime = {
  ...baseRuntime,
  async extractHymnPageFromBase64(input) {
    const img = sdk.baml.media.Image.fromBase64(input.base64, input.mimeType);
    return (await sdk.ExtractHymnPage(img, input.pageNumber, {
      service_hint: input.serviceHint ?? null,
    })) as unknown as SharedSongScore;
  },
  async repairHymnScoreFromBase64(input) {
    const img = sdk.baml.media.Image.fromBase64(input.base64, input.mimeType);
    return (await sdk.RepairHymnScore(
      img,
      input.candidateJson,
      input.report as unknown as sdk.ValidationReport,
    )) as unknown as SharedSongScore;
  },
};

export type * from "./baml.js";
