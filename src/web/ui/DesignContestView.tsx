import { useEffect, useMemo, useState } from "preact/hooks";
import { PART_NAMES, type PartName, type SongScore } from "../../shared/baml.js";
import {
  getActivePalette,
  getPartColors,
  PART_PALETTES,
  type PartPaletteScheme,
  setActivePalette,
  subscribePalette,
} from "../theme/palettes.js";
import { SheetMusicStage } from "./SheetMusicView.js";

export interface DesignContestViewProps {
  onBack: () => void;
}

const CONTEST_SAMPLE_SCORE: SongScore = {
  slug: "design-contest-chorale",
  title: "Chorale Sample",
  tune_name: "ST. PAUL",
  composer: null,
  key_tonic_pc: 5,
  mode: "major",
  beats_per_measure: 4,
  beat_unit: 4,
  pickup_beats: 0,
  default_bpm: 92,
  total_beats: 8,
  is_strophic: false,
  lyrics_enabled: true,
  phrases: [
    {
      index: 0,
      start_beat: 0,
      end_beat: 8,
      section_name: null,
      caption: null,
    },
  ],
  parts: {
    Soprano: [
      { start_beat: 0, duration_beat: 1, midi: 69, articulated: true, phrase_index: 0 },
      { start_beat: 1, duration_beat: 1, midi: 70, articulated: true, phrase_index: 0 },
      { start_beat: 2, duration_beat: 2, midi: 72, articulated: true, phrase_index: 0 },
      { start_beat: 4, duration_beat: 2, midi: 70, articulated: true, phrase_index: 0 },
      { start_beat: 6, duration_beat: 2, midi: 69, articulated: true, phrase_index: 0 },
    ],
    Alto: [
      { start_beat: 0, duration_beat: 1, midi: 65, articulated: true, phrase_index: 0 },
      { start_beat: 1, duration_beat: 1, midi: 65, articulated: true, phrase_index: 0 },
      { start_beat: 2, duration_beat: 2, midi: 67, articulated: true, phrase_index: 0 },
      { start_beat: 4, duration_beat: 2, midi: 65, articulated: true, phrase_index: 0 },
      { start_beat: 6, duration_beat: 2, midi: 64, articulated: true, phrase_index: 0 },
    ],
    Tenor: [
      { start_beat: 0, duration_beat: 1, midi: 60, articulated: true, phrase_index: 0 },
      { start_beat: 1, duration_beat: 1, midi: 62, articulated: true, phrase_index: 0 },
      { start_beat: 2, duration_beat: 2, midi: 60, articulated: true, phrase_index: 0 },
      { start_beat: 4, duration_beat: 2, midi: 62, articulated: true, phrase_index: 0 },
      { start_beat: 6, duration_beat: 2, midi: 60, articulated: true, phrase_index: 0 },
    ],
    Bass: [
      { start_beat: 0, duration_beat: 1, midi: 53, articulated: true, phrase_index: 0 },
      { start_beat: 1, duration_beat: 1, midi: 55, articulated: true, phrase_index: 0 },
      { start_beat: 2, duration_beat: 2, midi: 57, articulated: true, phrase_index: 0 },
      { start_beat: 4, duration_beat: 2, midi: 58, articulated: true, phrase_index: 0 },
      { start_beat: 6, duration_beat: 2, midi: 48, articulated: true, phrase_index: 0 },
    ],
  },
  verses: [
    {
      verse_number: 1,
      syllables: [
        { start_beat: 0, text: "O", hyphen_next: false },
        { start_beat: 1, text: "praise", hyphen_next: false },
        { start_beat: 2, text: "ye", hyphen_next: false },
        { start_beat: 4, text: "the", hyphen_next: false },
        { start_beat: 6, text: "Lord.", hyphen_next: false },
      ],
    },
  ],
};

const PULSE_WEIGHTS: Record<PartName, number> = {
  Soprano: 42,
  Alto: 26,
  Tenor: 18,
  Bass: 14,
};

function renderPitchGuidePreview(scheme: PartPaletteScheme, focusPart: PartName) {
  const rows: { part: PartName; y: number; bars: [number, number, number][] }[] = [
    {
      part: "Soprano",
      y: 20,
      bars: [
        [14, 52, 22],
        [72, 62, 18],
        [142, 74, 24],
        [222, 66, 20],
      ],
    },
    {
      part: "Alto",
      y: 38,
      bars: [
        [14, 52, 40],
        [72, 62, 38],
        [142, 74, 42],
        [222, 66, 39],
      ],
    },
    {
      part: "Tenor",
      y: 58,
      bars: [
        [14, 52, 58],
        [72, 62, 56],
        [142, 74, 60],
        [222, 66, 62],
      ],
    },
    {
      part: "Bass",
      y: 78,
      bars: [
        [14, 52, 78],
        [72, 62, 76],
        [142, 74, 72],
        [222, 66, 80],
      ],
    },
  ];
  const focusedRow = rows.find((r) => r.part === focusPart) ?? rows[0];
  const baseY = focusedRow ? (focusedRow.bars[0]?.[2] ?? 22) : 22;

  return (
    <svg
      class="contest-pitch-svg"
      viewBox="0 0 300 96"
      role="img"
      aria-label={`${scheme.name} pitch guide color comparison`}
    >
      <rect x="0" y="0" width="300" height="96" rx="8" fill="#F7F8FA" stroke="#DCE2EA" />
      <line x1="96" y1="6" x2="96" y2="90" stroke="rgba(0, 63, 136, 0.55)" stroke-width="1.5" />
      {rows.map((row) => {
        const tc = getPartColors(row.part, scheme);
        const isFocus = row.part === focusPart;
        return (
          <g key={row.part}>
            {row.bars.map(([x, w, y], i) => (
              <rect
                key={`${row.part}-${i}`}
                x={x}
                y={y - (isFocus ? 6 : 3.5)}
                width={w}
                height={isFocus ? 12 : 7}
                rx={isFocus ? 6 : 3.5}
                fill={isFocus ? tc.ribbonActiveFill : tc.otherFill}
                fill-opacity={isFocus ? 1 : 0.28}
                stroke={isFocus ? tc.ribbonStroke : "none"}
                stroke-width={isFocus ? 1.4 : 0}
              />
            ))}
          </g>
        );
      })}
      {/* Sample pitch feedback trace: green in-pocket -> amber drift -> red off-pitch */}
      <path
        d={`M 16 ${baseY + 1} C 36 ${baseY - 1}, 52 ${baseY}, 66 ${baseY}`}
        fill="none"
        stroke="#1E7A55"
        stroke-width="3"
        stroke-linecap="round"
      />
      <path
        d={`M 66 ${baseY} C 76 ${baseY - 5}, 84 ${baseY - 7}, 92 ${baseY - 9}`}
        fill="none"
        stroke="#C2801E"
        stroke-width="3"
        stroke-linecap="round"
      />
      <circle cx="96" cy={baseY - 10} r="3.5" fill="#B84448" stroke="#FFFFFF" stroke-width="1" />
    </svg>
  );
}

export function DesignContestView(props: DesignContestViewProps) {
  const [activePalette, setActiveState] = useState<PartPaletteScheme>(() => getActivePalette());
  const [focusPart, setFocusPart] = useState<PartName>("Soprano");

  useEffect(() => {
    return subscribePalette((next) => setActiveState(next));
  }, []);

  const totalWeight = useMemo(
    () => PART_NAMES.reduce((acc, part) => acc + PULSE_WEIGHTS[part], 0),
    [],
  );

  return (
    <main class="contest-shell" data-testid="design-contest-view">
      <header class="home-header">
        <div class="brand-lockup">
          <button
            type="button"
            class="btn btn-ghost"
            aria-label="Back to Choirdio"
            data-testid="contest-back-btn"
            onClick={props.onBack}
          >
            ←
          </button>
          <img src="/brand/saint-pauls-cross.png" alt="Choirdio" class="brand-logo" />
          <h1 class="brand-title">Choirdio · Palette Contest</h1>
        </div>

        <div class="contest-semantic-row">
          <span class="contest-anchor-chip">
            <span class="contest-dot" style={{ background: "#003F88" }} />
            #003F88 Anchor
          </span>
          <span class="contest-anchor-chip">
            <span class="contest-dot" style={{ background: "#1E7A55" }} />
            In-Tune
          </span>
          <span class="contest-anchor-chip">
            <span class="contest-dot" style={{ background: "#C2801E" }} />
            Drift
          </span>
          <span class="contest-anchor-chip">
            <span class="contest-dot" style={{ background: "#B84448" }} />
            Off
          </span>
        </div>
      </header>

      <section class="contest-focus-bar" aria-label="Highlight voice part">
        <fieldset class="dock-segmented" aria-label="Highlight voice part">
          {PART_NAMES.map((part) => {
            const active = focusPart === part;
            const tokens = getPartColors(part, activePalette);
            return (
              <button
                key={part}
                type="button"
                class={`dock-seg-btn ${active ? "part-pill-selected" : ""}`}
                aria-pressed={active}
                data-testid={`contest-focus-${part}`}
                style={
                  active
                    ? { background: tokens.main, borderColor: tokens.main, color: "#FFFFFF" }
                    : { borderColor: tokens.border, color: tokens.main }
                }
                onClick={() => setFocusPart(part)}
              >
                {part}
              </button>
            );
          })}
        </fieldset>
      </section>

      <section class="contest-grid">
        {PART_PALETTES.map((scheme) => {
          const isCurrent = activePalette.id === scheme.id;
          return (
            <article
              key={scheme.id}
              class={`contest-card ${isCurrent ? "contest-card-active" : ""}`}
              data-testid={`palette-card-${scheme.id}`}
            >
              <div class="contest-card-header">
                <div>
                  <h2 class="contest-card-title">{scheme.name}</h2>
                  <p class="contest-card-summary">{scheme.summary}</p>
                </div>
                <button
                  type="button"
                  class={`btn ${isCurrent ? "btn-primary" : "btn-navy-outline"}`}
                  aria-pressed={isCurrent}
                  data-testid={`select-palette-${scheme.id}`}
                  onClick={() => setActivePalette(scheme.id)}
                >
                  {isCurrent ? "Active" : "Use Palette"}
                </button>
              </div>

              <div class="contest-swatches">
                {PART_NAMES.map((part) => {
                  const tc = getPartColors(part, scheme);
                  return (
                    <div
                      key={part}
                      class="contest-swatch"
                      style={{ background: tc.soft, borderColor: tc.border }}
                    >
                      <div class="contest-swatch-top">
                        <span class="contest-swatch-chip" style={{ background: tc.main }}>
                          {part}
                        </span>
                        <span class="contest-swatch-hex">{tc.main}</span>
                      </div>
                      <span class="contest-swatch-meta">
                        {tc.label} · {tc.hueDeg}°
                      </span>
                    </div>
                  );
                })}
              </div>

              <div class="contest-pulse-preview">
                <div class="pulse-bar-track">
                  {PART_NAMES.map((part) => (
                    <span
                      key={part}
                      class="pulse-bar-seg"
                      style={{
                        width: `${(PULSE_WEIGHTS[part] / totalWeight) * 100}%`,
                        background: getPartColors(part, scheme).main,
                      }}
                    />
                  ))}
                </div>
                <div class="pulse-dots-row">
                  {PART_NAMES.map((part) => (
                    <span key={part} class="pulse-dot-item">
                      <span
                        class="pulse-dot"
                        style={{ background: getPartColors(part, scheme).main }}
                      />
                      <span>{PULSE_WEIGHTS[part]}</span>
                    </span>
                  ))}
                </div>
              </div>

              <div class="contest-previews-row">
                <div class="contest-stage-sample">
                  <SheetMusicStage
                    score={CONTEST_SAMPLE_SCORE}
                    myPart={focusPart}
                    activeVerseNumber={1}
                    currentBeat={2}
                    loop={null}
                    layout="grand"
                    palette={scheme}
                    hideToolbar={true}
                    onChangeLayout={() => undefined}
                    onSeekBeat={() => undefined}
                  />
                </div>
                <div class="contest-pitch-sample">{renderPitchGuidePreview(scheme, focusPart)}</div>
              </div>
            </article>
          );
        })}
      </section>
    </main>
  );
}
