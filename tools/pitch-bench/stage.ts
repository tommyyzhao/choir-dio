import score from "../../fixtures/o-come-o-come-emmanuel.json";
import type { SongScore } from "../../src/shared/baml";
import { PitchRollRenderer, type StripElementLike } from "../../src/web/stage/renderer";

// Observe the solid orb in the real overlay draw path, including its release fade.
// A positive control in the test suite catches changes to the drawing primitive.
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
    typeof document !== "undefined"
      ? document.body.appendChild(document.createElement("span"))
      : null;
  if (marker) {
    marker.className = "pitch-marker";
    marker.style.left = "109.2px";
    renderer.setMarker(marker);
  }
  const context = overlay.getContext("2d");
  if (!context) throw Error("Missing overlay context");
  let alpha = 0;
  const clear = context.clearRect.bind(context),
    arc = context.arc.bind(context);
  context.clearRect = (...args) => {
    alpha = 0;
    clear(...args);
  };
  context.arc = (...args) => {
    if (args[2] === 6.2) alpha = context.globalAlpha;
    arc(...args);
  };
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
        micActive: true,
        nowTimeSec,
      });
      if (marker) alpha = marker.hidden ? 0 : Number(marker.style.opacity);
      return { alpha, midi: alpha > 0 ? renderer.getVisualDisplayMidi() : null };
    },
  };
}
