import { useEffect } from "preact/hooks";
import type { Phrase, PhraseScore, ServiceSetSong } from "../../shared/baml.js";
import type { NextStepSuggestion } from "../state/insights.js";
import type { RecapSummaryWithInsights } from "../state/session.js";
import { getPartColors, type PartPaletteScheme } from "../theme/palettes.js";
import type { IconFamily } from "../theme/styles.js";
import { MedalBadge } from "./MedalBadge.js";
import { VoiceIcon } from "./VoiceIcons.js";

export interface RecapSheetProps {
  recap: RecapSummaryWithInsights | null;
  phrases: readonly Phrase[];
  palette?: PartPaletteScheme;
  iconFamily?: IconFamily;
  nextSundaySong: ServiceSetSong | null;
  onPracticeWeakestPhrase: (phraseIndex: number) => void;
  onPracticePhrase: (phraseIndex: number) => void;
  onRunAgain: () => void;
  onNextSundaySong: (slug: string) => void;
  onExecuteNextStep?: (step: NextStepSuggestion) => void;
  onClose: () => void;
}

function heatmapToneClass(ps: PhraseScore): string {
  if (ps.voiced_frames <= 0) return "heatmap-cell-neutral";
  if (ps.accuracy_pct >= 80) return "heatmap-cell-sage";
  if (ps.accuracy_pct >= 55) return "heatmap-cell-amber";
  return "heatmap-cell-terracotta";
}

/**
 * Shown only after rehearsals with live pitch tracking enabled; mic-off runs finish silently.
 */
export function RecapSheet(props: RecapSheetProps) {
  const { recap, nextSundaySong, onExecuteNextStep } = props;
  const open = Boolean(recap?.mic_enabled);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        props.onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, props.onClose]);

  if (!recap?.mic_enabled) return null;

  const insights = recap.insights;
  const weakestIndex = recap.weakest_phrase_idx;
  const weakestTarget = weakestIndex ?? props.phrases[0]?.index ?? 0;
  const partTokens = getPartColors(recap.part, props.palette);
  const earnedTier = insights?.earnedTier ?? 0;
  const isCelebration = Boolean(insights?.isTruePersonalBest || insights?.tierUp);
  const goldenSet = new Set(insights?.goldenPhraseIndices ?? []);
  const deltaRounded =
    recap.personal_best_delta !== null && recap.personal_best_delta !== undefined
      ? Math.round(recap.personal_best_delta)
      : null;
  const deltaText =
    deltaRounded !== null && deltaRounded !== 0
      ? `${deltaRounded > 0 ? "+" : ""}${deltaRounded}%`
      : null;

  const smartStep = insights?.nextStep && onExecuteNextStep ? insights.nextStep : null;
  const primaryIsPracticeWeakest = !smartStep || smartStep.kind === "practice-phrase";
  const primaryIsSingAgain = smartStep?.kind === "sing-again";
  const primaryIsNextSong = smartStep?.kind === "next-song";

  return (
    <div class="modal-backdrop">
      <button
        type="button"
        class="modal-backdrop-dismiss"
        aria-label="Close recap"
        onClick={props.onClose}
      />
      <section
        class="sheet-panel recap-sheet-reveal"
        role="dialog"
        aria-label="Rehearsal Recap"
        data-testid="recap-sheet"
      >
        <div class="sheet-header">
          <h2 class="sheet-title">Tuning Summary</h2>
          <button
            type="button"
            class="btn btn-ghost btn-icon-round"
            aria-label="Close recap"
            onClick={props.onClose}
          >
            ✕
          </button>
        </div>

        <div class={`recap-score-hero ${isCelebration ? "recap-score-hero-celebrate" : ""}`}>
          <div class="recap-hero-left">
            <div
              class="recap-companion-halo"
              style={{
                background: partTokens.soft,
                color: partTokens.main,
                boxShadow: `0 0 22px ${partTokens.glow}`,
              }}
            >
              <VoiceIcon
                family={props.iconFamily ?? "critters"}
                part={recap.part}
                size={38}
                mood={isCelebration ? "radiant" : "in-pocket"}
              />
            </div>
            <div class="recap-hero-stats">
              <div class="recap-pct-row">
                <div class="recap-pct" data-testid="recap-accuracy">
                  {Math.round(recap.accuracy_pct)}%
                </div>
                {deltaText && (
                  <span
                    class={`recap-delta ${deltaRounded && deltaRounded > 0 ? "recap-delta-up" : ""}`}
                    data-testid="recap-summary-line"
                  >
                    {deltaText}
                  </span>
                )}
              </div>
            </div>
          </div>

          <MedalBadge
            size="hero"
            tier={earnedTier}
            accuracyPct={recap.accuracy_pct}
            accentColor={partTokens.main}
            showLabel={false}
          />
        </div>

        {insights?.coachTip && (
          <div class="recap-coach-tip" data-testid="recap-coach-tip">
            {insights.coachTip}
          </div>
        )}

        {recap.phrase_scores.length > 0 && (
          <div class="phrase-flow" data-testid="phrase-heatmap">
            {recap.phrase_scores.map((ps, idx) => {
              const phrase = props.phrases[ps.phrase_index];
              const label =
                ps.section_name?.trim() ||
                phrase?.section_name?.trim() ||
                `Phrase ${ps.phrase_index + 1}`;
              const beatSpan = phrase ? Math.max(1, phrase.end_beat - phrase.start_beat) : 4;
              const isWeakest =
                weakestIndex !== null &&
                weakestIndex !== undefined &&
                ps.phrase_index === weakestIndex;
              const isGolden = goldenSet.has(ps.phrase_index);
              const pctText = ps.voiced_frames > 0 ? `${Math.round(ps.accuracy_pct)}%` : "—";
              return (
                <button
                  key={ps.phrase_index}
                  type="button"
                  class={`phrase-flow-seg ${heatmapToneClass(ps)} ${
                    isGolden ? "heatmap-cell-gold" : ""
                  } ${isWeakest ? "phrase-flow-seg-weakest" : ""}`.trim()}
                  style={
                    {
                      "--i": idx,
                      flexGrow: beatSpan,
                    } as Record<string, number>
                  }
                  aria-label={`Practice ${label}: ${
                    ps.voiced_frames > 0
                      ? `${Math.round(ps.accuracy_pct)}%${isGolden ? ", Gold phrase" : ""}`
                      : "no mic frames"
                  }`}
                  title={`${label} · ${pctText}`}
                  onClick={() => props.onPracticePhrase(ps.phrase_index)}
                >
                  <span class="phrase-flow-bar" aria-hidden="true" />
                  <span class="phrase-flow-tick">
                    {pctText}
                    {isGolden ? " ★" : ""}
                  </span>
                  {isWeakest && <span class="phrase-flow-weak-dot" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        )}

        <div class="recap-actions">
          {smartStep && onExecuteNextStep ? (
            <button
              type="button"
              class="btn btn-primary recap-primary-cta"
              data-testid={
                primaryIsPracticeWeakest ? "practice-weakest-btn" : "recap-next-step-btn"
              }
              onClick={() => onExecuteNextStep(smartStep)}
            >
              <span>{smartStep.label}</span>
              {smartStep.sublabel && <span class="recap-next-sublabel">{smartStep.sublabel}</span>}
            </button>
          ) : (
            <button
              type="button"
              class="btn btn-primary"
              data-testid="practice-weakest-btn"
              onClick={() => props.onPracticeWeakestPhrase(weakestTarget)}
            >
              Loop Weakest
              {recap.weakest_phrase_label ? ` · ${recap.weakest_phrase_label}` : ""}
            </button>
          )}

          <div class="recap-secondary-row">
            {!primaryIsPracticeWeakest && (
              <button
                type="button"
                class="btn"
                data-testid="practice-weakest-btn"
                onClick={() => props.onPracticeWeakestPhrase(weakestTarget)}
              >
                Loop Weakest
              </button>
            )}
            {!primaryIsSingAgain && (
              <button type="button" class="btn" onClick={props.onRunAgain}>
                Sing Again
              </button>
            )}
            {nextSundaySong && !primaryIsNextSong && (
              <button
                type="button"
                class="btn"
                onClick={() => props.onNextSundaySong(nextSundaySong.song_slug)}
              >
                Next Hymn
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
