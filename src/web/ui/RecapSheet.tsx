import { useEffect } from "preact/hooks";
import type { Phrase, PhraseScore, RecapSummary, ServiceSetSong } from "../../shared/baml.js";
import { getPartColors, type PartPaletteScheme } from "../theme/palettes.js";
import type { IconFamily } from "../theme/styles.js";
import { VoiceIcon } from "./VoiceIcons.js";

export interface RecapSheetProps {
  recap: RecapSummary | null;
  phrases: readonly Phrase[];
  palette?: PartPaletteScheme;
  iconFamily?: IconFamily;
  nextSundaySong: ServiceSetSong | null;
  onPracticeWeakestPhrase: (phraseIndex: number) => void;
  onPracticePhrase: (phraseIndex: number) => void;
  onRunAgain: () => void;
  onNextSundaySong: (slug: string) => void;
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
  const { recap, nextSundaySong } = props;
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

  const weakestIndex = recap.weakest_phrase_idx;
  const weakestTarget = weakestIndex ?? props.phrases[0]?.index ?? 0;
  const partTokens = getPartColors(recap.part, props.palette);

  return (
    <div class="modal-backdrop">
      <button
        type="button"
        class="modal-backdrop-dismiss"
        aria-label="Close recap"
        onClick={props.onClose}
      />
      <section
        class="sheet-panel"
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

        <div class="recap-score-hero" style={{ borderLeft: `4px solid ${partTokens.main}` }}>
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
                mood="in-pocket"
              />
            </div>
            <div>
              <div class="setting-label" style={{ color: partTokens.main }}>
                {recap.part}
              </div>
              <div class="recap-pct" data-testid="recap-accuracy">
                {Math.round(recap.accuracy_pct)}%
              </div>
            </div>
          </div>
          <div class="recap-delta" data-testid="recap-summary-line">
            {recap.summary_line}
          </div>
        </div>

        {recap.phrase_scores.length > 0 && (
          <div class="setting-group">
            <span class="setting-label">Phrases</span>
            <div class="phrase-heatmap" data-testid="phrase-heatmap">
              {recap.phrase_scores.map((ps) => {
                const phrase = props.phrases[ps.phrase_index];
                const label =
                  ps.section_name?.trim() ||
                  phrase?.section_name?.trim() ||
                  `Phrase ${ps.phrase_index + 1}`;
                const isWeakest =
                  weakestIndex !== null &&
                  weakestIndex !== undefined &&
                  ps.phrase_index === weakestIndex;
                return (
                  <button
                    key={ps.phrase_index}
                    type="button"
                    class={`heatmap-cell ${heatmapToneClass(ps)} ${
                      isWeakest ? "heatmap-cell-weakest" : ""
                    }`}
                    aria-label={`Practice ${label}: ${
                      ps.voiced_frames > 0 ? `${Math.round(ps.accuracy_pct)}%` : "no mic frames"
                    }`}
                    onClick={() => props.onPracticePhrase(ps.phrase_index)}
                  >
                    <span>{label}</span>
                    <span>{ps.voiced_frames > 0 ? `${Math.round(ps.accuracy_pct)}%` : "—"}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div class="recap-actions">
          <button
            type="button"
            class="btn btn-primary"
            data-testid="practice-weakest-btn"
            onClick={() => props.onPracticeWeakestPhrase(weakestTarget)}
          >
            Loop Weakest
            {recap.weakest_phrase_label ? ` · ${recap.weakest_phrase_label}` : ""}
          </button>
          <div class="recap-secondary-row">
            <button type="button" class="btn" onClick={props.onRunAgain}>
              Sing Again
            </button>
            {nextSundaySong && (
              <button
                type="button"
                class="btn btn-brass"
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
