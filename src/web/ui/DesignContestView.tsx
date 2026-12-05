import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { PART_NAMES, type PartName, type SongScore } from "../../shared/baml.js";
import { getPartColors, VESPER_ROSE_LIGHT } from "../theme/palettes.js";
import {
  DESIGN_STYLES,
  type DesignStyleSpec,
  getActiveDesignStyle,
  setActiveDesignStyle,
  subscribeDesignStyle,
} from "../theme/styles.js";
import { AcousticAura, createInitialAuraReactiveState } from "./AcousticAura.js";
import { LiquidPartPicker } from "./LiquidPartPicker.js";
import { SheetMusicStage } from "./SheetMusicView.js";
import { IconBack, IconSparkles, VoiceIcon } from "./VoiceIcons.js";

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

function renderPitchGuidePreview(
  style: DesignStyleSpec,
  focusPart: PartName,
  liveSinging: boolean,
) {
  const ct = style.canvasTheme;
  const rows: { part: PartName; bars: [number, number, number][] }[] = [
    {
      part: "Soprano",
      bars: [
        [14, 52, 22],
        [72, 66, 18],
        [144, 72, 23],
        [222, 64, 20],
      ],
    },
    {
      part: "Alto",
      bars: [
        [14, 52, 40],
        [72, 66, 38],
        [144, 72, 42],
        [222, 64, 39],
      ],
    },
    {
      part: "Tenor",
      bars: [
        [14, 52, 58],
        [72, 66, 56],
        [144, 72, 60],
        [222, 64, 62],
      ],
    },
    {
      part: "Bass",
      bars: [
        [14, 52, 78],
        [72, 66, 76],
        [144, 72, 72],
        [222, 64, 80],
      ],
    },
  ];
  const focusedRow = rows.find((r) => r.part === focusPart) ?? rows[0];
  const activeBar = focusedRow?.bars[1] ?? [72, 66, 22];
  const baseY = activeBar[2];
  const focusTokens = getPartColors(focusPart, style.palette);

  return (
    <div class="contest-pitch-frame" style={{ color: focusTokens.main }}>
      <svg
        class="contest-pitch-svg"
        viewBox="0 0 300 98"
        role="img"
        aria-label={`${style.name} pitch guide rehearsal preview`}
      >
        <rect
          x="0"
          y="0"
          width="300"
          height="98"
          rx="10"
          fill={ct.background}
          stroke={style.tone === "dark" ? "rgba(255,255,255,0.12)" : "#DCE2EA"}
        />
        <line x1="98" y1="6" x2="98" y2="92" stroke={ct.nowLine} stroke-width="1.6" />

        {rows.map((row) => {
          const tc = getPartColors(row.part, style.palette);
          const isFocus = row.part === focusPart;
          return (
            <g key={row.part}>
              {row.bars.map(([x, w, y], i) => {
                const isLit = isFocus && i === 1 && liveSinging;
                return (
                  <g key={`${row.part}-${i}`}>
                    {isLit && (
                      <rect
                        x={x - 3}
                        y={y - 9}
                        width={w + 6}
                        height="18"
                        rx="9"
                        fill={ct.sage}
                        fill-opacity="0.24"
                      />
                    )}
                    <rect
                      x={x}
                      y={y - (isFocus ? 6 : 3.5)}
                      width={w}
                      height={isFocus ? 12 : 7}
                      rx={isFocus ? 6 : 3.5}
                      fill={isFocus ? tc.ribbonActiveFill : tc.otherFill}
                      fill-opacity={isFocus ? 1 : 0.28}
                      stroke={isLit ? ct.sage : isFocus ? tc.ribbonStroke : "none"}
                      stroke-width={isLit ? 1.7 : isFocus ? 1.2 : 0}
                    />
                  </g>
                );
              })}
            </g>
          );
        })}

        {/* In-pocket vocal ribbon + soft fuzzy singing orb & celebration sparkles */}
        <path
          d={`M 16 ${baseY + 2} C 36 ${baseY + 1}, 62 ${baseY}, 98 ${baseY}`}
          fill="none"
          stroke={ct.sage}
          stroke-width={liveSinging ? "7.5" : "4"}
          stroke-opacity={liveSinging ? "0.24" : "0.6"}
          stroke-linecap="round"
        />
        <path
          d={`M 16 ${baseY + 2} C 36 ${baseY + 1}, 62 ${baseY}, 98 ${baseY}`}
          fill="none"
          stroke={ct.sage}
          stroke-width="3.2"
          stroke-linecap="round"
        />

        {liveSinging && (
          <>
            <circle cx="80" cy={baseY - 10} r="2.2" fill={ct.sage} opacity="0.6" />
            <circle cx="89" cy={baseY + 9} r="1.8" fill={focusTokens.main} opacity="0.55" />
            <circle cx="98" cy={baseY} r="13" fill={ct.sage} opacity="0.18" class="svg-orb-pulse" />
            <circle cx="98" cy={baseY} r="8" fill={ct.sage} opacity="0.28" class="svg-orb-pulse" />
          </>
        )}
        <circle
          cx="98"
          cy={baseY}
          r="4.2"
          fill={ct.sage}
          stroke={ct.background}
          stroke-width="1.3"
        />
      </svg>

      <div
        class={`contest-mini-companion ${liveSinging ? "contest-mini-companion-live" : ""}`}
        style={{
          background:
            style.tone === "dark" ? "rgba(18, 20, 32, 0.85)" : "rgba(255, 255, 255, 0.88)",
          borderColor: liveSinging ? ct.sage : focusTokens.border,
          color: focusTokens.main,
        }}
      >
        <VoiceIcon
          family={style.iconFamily}
          part={focusPart}
          size={17}
          mood={liveSinging ? "in-pocket" : "active"}
        />
        <span>{liveSinging ? "In Tune" : style.partNicknames[focusPart]}</span>
      </div>
    </div>
  );
}

export function DesignContestView(props: DesignContestViewProps) {
  const [activeStyle, setActiveStyleState] = useState<DesignStyleSpec>(() =>
    getActiveDesignStyle(),
  );
  const [focusPart, setFocusPart] = useState<PartName>("Soprano");
  const [cardParts, setCardParts] = useState<Record<string, PartName>>({});
  const [simulateSinging, setSimulateSinging] = useState(true);
  const auraRef = useRef(createInitialAuraReactiveState());

  useEffect(() => {
    return subscribeDesignStyle((next) => setActiveStyleState(next));
  }, []);

  useEffect(() => {
    auraRef.current.resonance = simulateSinging ? 0.72 : 0;
    auraRef.current.energy = simulateSinging ? 0.62 : 0.16;
  }, [simulateSinging]);

  const beatPosition = simulateSinging ? 2 : 0;
  const lockedSwatches = useMemo(
    () =>
      PART_NAMES.map((part) => ({
        part,
        tokens: getPartColors(part, VESPER_ROSE_LIGHT),
      })),
    [],
  );

  return (
    <main class="contest-shell" data-testid="design-contest-view">
      <AcousticAura style={activeStyle} activePart={focusPart} reactiveRef={auraRef} />

      <header class="home-header">
        <div class="brand-lockup">
          <button
            type="button"
            class="btn btn-ghost btn-icon-round"
            aria-label="Back to Choirdio"
            data-testid="contest-back-btn"
            onClick={props.onBack}
          >
            <IconBack />
          </button>
          <img src="/brand/saint-pauls-cross.png" alt="Choirdio" class="brand-logo" />
          <div>
            <h1 class="brand-title">Choirdio · Vibe Studio</h1>
            <p class="contest-subtitle">
              Stained-Glass Light Studio · Canonical Dark &amp; Critters
            </p>
          </div>
        </div>

        <fieldset class="contest-semantic-row" aria-label="Locked Vesper Rose and Teal voices">
          {lockedSwatches.map(({ part, tokens }) => (
            <span key={part} class="contest-anchor-chip">
              <span class="contest-dot" style={{ background: tokens.main }} />
              {part}
            </span>
          ))}
        </fieldset>
      </header>

      <section class="contest-toolbar" aria-label="Studio controls">
        <div class="contest-focus-picker">
          <LiquidPartPicker
            selectedPart={focusPart}
            style={activeStyle}
            onSelect={(part) => {
              setFocusPart(part);
              setCardParts({});
            }}
            testIdPrefix="contest-focus"
            ariaLabel="Highlight voice part"
          />
        </div>

        <button
          type="button"
          class={`btn btn-liquid ${simulateSinging ? "btn-primary" : ""}`}
          aria-pressed={simulateSinging}
          data-testid="contest-simulate-singing"
          onClick={() => setSimulateSinging((prev) => !prev)}
        >
          <IconSparkles />
          <span>{simulateSinging ? "Live Singing: On" : "Live Singing: Off"}</span>
        </button>
      </section>

      <section class="contest-grid">
        {DESIGN_STYLES.map((style) => {
          const isCurrent = activeStyle.id === style.id;
          const cardFocus = cardParts[style.id] ?? focusPart;
          const focusTokens = getPartColors(cardFocus, style.palette);
          const secTokens = getPartColors(
            cardFocus === "Soprano" ? "Tenor" : "Soprano",
            style.palette,
          );

          return (
            <article
              key={style.id}
              data-style={style.id}
              data-tone={style.tone}
              class={`contest-card contest-vibe-card ${isCurrent ? "contest-card-active" : ""}`}
              data-testid={`style-card-${style.id}`}
            >
              <div
                class={`contest-card-aura aura-preview-${style.auraMode}`}
                aria-hidden="true"
                style={{
                  "--preview-color": focusTokens.glow,
                  "--preview-sec": secTokens.glow,
                }}
              />

              <div class="contest-card-body">
                <div class="contest-card-header">
                  <div>
                    <div class="contest-card-badges">
                      <span class={`tone-pill tone-pill-${style.tone}`}>
                        {style.id === "cathedral-glass"
                          ? "Canonical Dark"
                          : style.id === "stained-sunlight"
                            ? "Default · Light"
                            : "Light"}
                      </span>
                      <span class="contest-tagline">{style.tagline}</span>
                    </div>
                    <h2 class="contest-card-title">{style.name}</h2>
                    <p class="contest-card-summary">{style.summary}</p>
                  </div>

                  <button
                    type="button"
                    class={`btn btn-liquid ${isCurrent ? "btn-primary" : "btn-navy-outline"}`}
                    aria-pressed={isCurrent}
                    data-testid={`select-style-${style.id}`}
                    onClick={() => setActiveDesignStyle(style.id)}
                  >
                    {isCurrent ? "Active" : "Use Vibe"}
                  </button>
                </div>

                <LiquidPartPicker
                  selectedPart={cardFocus}
                  style={style}
                  onSelect={(nextPart) =>
                    setCardParts((prev) => ({
                      ...prev,
                      [style.id]: nextPart,
                    }))
                  }
                  testIdPrefix={`card-${style.id}-part`}
                  ariaLabel={`${style.name} voice preview`}
                  compact
                  showNicknames
                />

                <div class="contest-previews-row">
                  <div class="contest-stage-sample">
                    <SheetMusicStage
                      score={CONTEST_SAMPLE_SCORE}
                      myPart={cardFocus}
                      activeVerseNumber={1}
                      currentBeat={beatPosition}
                      loop={null}
                      layout="grand"
                      palette={style.palette}
                      iconFamily={style.iconFamily}
                      hideToolbar={true}
                      onChangeLayout={() => undefined}
                      onSeekBeat={() => undefined}
                    />
                  </div>
                  <div class="contest-pitch-sample">
                    {renderPitchGuidePreview(style, cardFocus, simulateSinging)}
                  </div>
                </div>
              </div>
            </article>
          );
        })}
      </section>
    </main>
  );
}
