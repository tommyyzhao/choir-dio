import score from "../../fixtures/o-come-o-come-emmanuel.json";
import type { SongScore } from "../../src/shared/baml";
import { PitchRollRenderer, type StripElementLike } from "../../test/reference/stage/renderer";

// Observes the production marker, including its release fade.
export function stage(canvas: () => StripElementLike) {
  const strip = canvas(),
    ink = canvas(),
    overlay = canvas();
  const renderer = new PitchRollRenderer(ink);
  renderer.setStrip(strip);
  renderer.setOverlay(overlay);
  renderer.resize(390, 500, 2);
  renderer.setScore(score as unknown as SongScore);
  const marker =
    typeof document === "undefined"
      ? ({ style: {}, hidden: true } as HTMLElement)
      : document.body.appendChild(document.createElement("span"));
  marker.className = "pitch-marker";
  marker.style.left = "109.2px";
  renderer.setMarker(marker);
  return {
    renderer,
    draw(nowTimeSec: number, playing: boolean, currentBeat: number) {
      renderer.render({
        currentBeat,
        myPart: playing ? "Soprano" : "Bass",
        zoomMode: "my-part",
        audibleParts: { Soprano: true, Alto: true, Tenor: true, Bass: true },
        activeVerseNumber: 1,
        activePhraseIndex: 0,
        loop: null,
        countInBeatsRemaining: 0,
        isPlaying: playing,
        nowTimeSec,
      });
      const alpha = marker.hidden ? 0 : Number(marker.style.opacity);
      return { alpha, midi: alpha > 0 ? renderer.getVisualDisplayMidi() : null };
    },
  };
}
