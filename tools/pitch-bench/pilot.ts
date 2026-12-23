import { scoreTime } from "../../test/reference/pitch/clock";
import { WorkletPitchTracker } from "../../test/reference/pitch/tracker";
import { beatSec, delayMs, melody, PilotScore } from "./pilot-score";

const key = "choir-dio.six-notes.v1";
const titles = [
  "First take",
  "Guided practice I",
  "Guided practice II",
  "Sing from memory",
  "One day later",
];
type State = { tonic: number; takes: ReturnType<PilotScore["summary"]>[] };
const get = (id: string) => document.getElementById(id) as HTMLElement;
const action = get("action") as HTMLButtonElement,
  stop = get("stop"),
  select = document.querySelector("select") as HTMLSelectElement;
const cue = get("cue"),
  beats = get("beats"),
  hint = get("hint"),
  dot = get("dot"),
  meter = get("meter");
const slots = melody.map(() => beats.appendChild(document.createElement("span")));
let state: State = JSON.parse(localStorage.getItem(key) ?? "null") ?? { tonic: 57, takes: [] };
select.value = String(state.tonic);
let cancel: (() => void) | undefined;
let heard = false;
const due = () => (state.takes[3]?.time ?? 0) + delayMs;
const waiting = () => state.takes.length === 4 && Date.now() < due();
function pulse(i: number) {
  for (const [j, slot] of slots.entries()) slot.classList.toggle("on", j === i);
}
function render() {
  const index = state.takes.length,
    done = index === 5,
    wait = waiting(),
    guided = index === 1 || index === 2;
  const preview = !heard && (guided || index === 0);
  get("step").textContent = done ? "Complete" : `Take ${index + 1} of 5`;
  (document.querySelector("h1") as HTMLElement).textContent = done
    ? "Your three solo takes"
    : (titles[index] ?? "");
  get("instructions").textContent = done
    ? "Each take used the same starting note and silent beat. Compare the first take with the two memory takes. A single pilot cannot separate the effects of feedback and repetition."
    : wait
      ? "The last take unlocks 24 hours after your first memory take. Please avoid rehearsing this melody until then. Return here in the same browser."
      : preview
        ? guided
          ? "Listen once more. Then follow the note names and aim for the center of the pitch bar while you sing."
          : "Pick a comfortable starting note. The melody rises five semitones. Listen to the six notes, then sing them back on “loo”, one per beat."
        : "You’ll hear just the starting note, then see a three-beat count. Sing one “loo” on each numbered beat." +
          (guided
            ? " Aim for the middle of the bar."
            : " Use your memory. There’s no accompaniment or pitch display.");
  get("part").hidden = index !== 0 || heard;
  action.hidden = done || wait;
  action.disabled = false;
  action.textContent = preview ? "Listen to the melody" : "Start with microphone";
  stop.hidden = true;
  get("clear").hidden = false;
  cue.textContent = wait
    ? `Return ${new Date(due()).toLocaleString()}`
    : done
      ? "Results saved in this browser"
      : preview
        ? "Six beats · 75 BPM"
        : "Ready for the starting note";
  pulse(-1);
  beats.hidden = wait || done;
  beats.style.display = beats.hidden ? "none" : "";
  hint.textContent = "";
  get("feedback").hidden = !guided || preview;
  meter.hidden = dot.hidden = true;
  slots.forEach((slot, i) => {
    slot.textContent = String(i + 1);
  });
  if (done) {
    const table = document.createElement("table");
    const header = table.createTHead().insertRow();
    for (const label of ["Take", "In tune", "Voiced", "Median error"]) {
      const cell = document.createElement("th");
      cell.scope = "col";
      cell.textContent = label;
      header.appendChild(cell);
    }
    const body = table.createTBody();
    const row = (labels: string[]) => {
      const tr = body.insertRow();
      for (const label of labels) tr.insertCell().textContent = label;
    };
    for (const i of [0, 3, 4]) {
      const t = state.takes[i];
      if (t)
        row([
          ["First", "Immediate", "Delayed"][i === 0 ? 0 : i - 2] as string,
          `${Math.round((100 * t.within) / t.total)}%`,
          `${t.voiced}/${t.total}`,
          t.median === null ? "—" : `${t.median}¢`,
        ]);
    }
    const note = document.createElement("p");
    note.textContent =
      "In tune means within 50 cents in the sung octave. Each take has 60 checks. Missed pitches count against the score. Median error covers voiced checks only.";
    const [baseline, , , immediate, delayed] = state.takes;
    if (baseline && immediate && delayed) {
      const delta = (within: number) => {
        const points = (100 * (within - baseline.within)) / baseline.total;
        return (points > 0 ? "+" : "") + points.toFixed(1);
      };
      const hours = ((delayed.time - immediate.time) / 3600000).toFixed(1);
      cue.textContent = `Change from your first take`;
      hint.textContent = `${delta(immediate.within)} percentage points immediately and ${delta(delayed.within)} after ${hours} hours.`;
    }
    get("results").replaceChildren(table, note);
  }
}
function sound(ctx: AudioContext, midi: number, at: number) {
  const voice = ctx.createOscillator(),
    gain = ctx.createGain();
  voice.type = "triangle";
  voice.frequency.value = 440 * 2 ** ((midi - 69) / 12);
  voice.connect(gain).connect(ctx.destination);
  gain.gain
    .setValueAtTime(0, at)
    .linearRampToValueAtTime(0.12, at + 0.025)
    .setValueAtTime(0.12, at + 0.49)
    .linearRampToValueAtTime(0, at + 0.67);
  voice.start(at);
  voice.stop(at + 0.68);
}
function name(midi: number) {
  return (
    ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"][midi % 12] +
    String(Math.floor(midi / 12) - 1)
  );
}
async function start() {
  if (cancel || waiting() || state.takes.length >= 5) return;
  const index = state.takes.length,
    guided = index === 1 || index === 2,
    preview = !heard && (guided || index === 0);
  const tonic = Number(select.value);
  const ctx = new AudioContext({ latencyHint: "interactive" });
  const tracker = new WorkletPitchTracker();
  const score = new PilotScore();
  let closed = false,
    raf = 0;
  const finish = async (message = "") => {
    if (closed) return;
    closed = true;
    cancelAnimationFrame(raf);
    clearTimeout(timeout);
    await Promise.allSettled([tracker.dispose(), ctx.close()]);
    cancel = undefined;
    select.disabled = false;
    get("notice").textContent = message;
    render();
  };
  cancel = () => void finish("Stopped. This take was discarded.");
  const timeout = setTimeout(
    () => void finish("Audio timed out. Check your browser’s microphone permission and try again."),
    45000,
  );
  action.disabled = select.disabled = true;
  stop.hidden = false;
  get("clear").hidden = true;
  get("notice").textContent = "";
  cue.textContent = preview ? "Listen" : "Waiting for microphone…";
  try {
    await ctx.resume();
    if (closed) return;
    if (!preview) {
      await tracker.start(ctx);
      if (closed) return;
      if (tracker.usesDedicatedContext || !tracker.isContextRunning)
        throw Error("Choose the built-in speakers and microphone, then try again.");
    }
    const first = ctx.currentTime + 0.15;
    const begin = first + (preview ? 0 : 4) * beatSec;
    const end = begin + melody.length * beatSec;
    if (preview) {
      for (const [i, step] of melody.entries()) sound(ctx, tonic + step, first + i * beatSec);
    } else sound(ctx, tonic, first);
    if (!preview) {
      tracker.onFrame((f) => {
        const beat = (scoreTime(f.timestampSec) - begin) / beatSec;
        score.observe(beat, f.midiFloat, tonic);
        if (!guided || beat < 0 || beat >= melody.length) return;
        const target = tonic + (melody[Math.floor(beat)] as number);
        dot.hidden = f.midiFloat === null;
        if (f.midiFloat === null) {
          hint.textContent = "Listening…";
          return;
        }
        const cents = Math.round((f.midiFloat - target) * 100);
        dot.style.left = `${Math.min(100, Math.max(0, 50 + cents / 5))}%`;
        hint.textContent =
          Math.abs(cents) <= 50 ? "In tune" : `${Math.abs(cents)}¢ ${cents < 0 ? "low" : "high"}`;
      });
    }
    let last = -100;
    function tick() {
      if (closed) return;
      const beat = Math.floor((ctx.currentTime - begin) / beatSec);
      if (beat !== last) {
        last = beat;
        pulse(beat);
        const step = melody[beat];
        cue.textContent = preview
          ? "Listen"
          : beat < -3
            ? "Starting note"
            : beat < 0
              ? `Count in · ${-beat}`
              : step === undefined
                ? "Finished"
                : guided
                  ? `Sing · ${name(tonic + step)}`
                  : "Sing";
        meter.hidden = preview || !guided || step === undefined;
      }
      if (ctx.currentTime < end + 0.12) {
        raf = requestAnimationFrame(tick);
        return;
      }
      if (preview) {
        heard = true;
        void finish();
        return;
      }
      const result = score.summary();
      if (!result.voiced) {
        void finish("No clear voice detected. Check your microphone and repeat this take.");
        return;
      }
      const next = { tonic, takes: [...state.takes, result] };
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        void finish("This browser could not save your result. Enable local storage and try again.");
        return;
      }
      state = next;
      heard = false;
      void finish();
    }
    tick();
  } catch (e) {
    void finish(e instanceof Error ? e.message : "Unable to start audio.");
  }
}
action.onclick = () => void start();
stop.onclick = () => cancel?.();
get("clear").onclick = () => {
  if (!cancel && confirm("Erase all results for this pilot?")) {
    localStorage.removeItem(key);
    location.reload();
  }
};
document.addEventListener("visibilitychange", () => {
  if (document.hidden) cancel?.();
});
window.addEventListener("pagehide", () => cancel?.());
window.addEventListener("storage", (event) => {
  if (event.key === key) {
    cancel?.();
    location.reload();
  }
});
setInterval(() => {
  if (!cancel && state.takes.length === 4 && action.hidden && !waiting()) render();
}, 1000);
render();
