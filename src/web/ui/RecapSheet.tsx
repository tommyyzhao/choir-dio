import type { Phrase, PhraseScore, RecapSummary, ServiceSetSong } from "../../shared/baml.js";

export interface RecapSheetProps {
  recap: RecapSummary | null;
  phrases: readonly Phrase[];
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

export function RecapSheet(props: RecapSheetProps) {
  const { recap, nextSundaySong } = props;
  if (!recap) return null;

  const weakestIndex = recap.weakest_phrase_idx;
  const weakestTarget = weakestIndex ?? props.phrases[0]?.index ?? 0;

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
          <h2 class="sheet-title">{recap.mic_enabled ? "Run Recap" : "Practice Logged"}</h2>
          <button
            type="button"
            class="btn btn-ghost"
            aria-label="Close recap"
            onClick={props.onClose}
          >
            ✕
          </button>
        </div>

        {recap.mic_enabled ? (
          <>
            <div class="recap-score-hero">
              <div>
                <div class="setting-label">In-Tune · {recap.part}</div>
                <div class="recap-pct" data-testid="recap-accuracy">
                  {Math.round(recap.accuracy_pct)}%
                </div>
              </div>
              <div class="recap-delta" data-testid="recap-summary-line">
                {recap.summary_line}
              </div>
            </div>

            {recap.phrase_scores.length > 0 && (
              <div class="setting-group">
                <span class="setting-label">Phrase Heatmap (tap to loop)</span>
                <div class="phrase-heatmap" data-testid="phrase-heatmap">
                  {recap.phrase_scores.map((ps) => {
                    const phrase = props.phrases[ps.phrase_index];
                    const label =
                      ps.section_name?.trim() ||
                      phrase?.section_name?.trim() ||
                      `P${ps.phrase_index + 1}`;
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
                        <span>
                          {ps.voiced_frames > 0 ? `${Math.round(ps.accuracy_pct)}%` : "—"}
                        </span>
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
                Practice Weakest Phrase
                {recap.weakest_phrase_label ? ` (${recap.weakest_phrase_label})` : ""}
              </button>
              <div class="recap-secondary-row">
                <button type="button" class="btn" onClick={props.onRunAgain}>
                  Run Again
                </button>
                {nextSundaySong && (
                  <button
                    type="button"
                    class="btn btn-brass"
                    onClick={() => props.onNextSundaySong(nextSundaySong.song_slug)}
                  >
                    Next Sunday Song
                  </button>
                )}
              </div>
            </div>
          </>
        ) : (
          <>
            <p class="hint-text" style={{ margin: 0 }}>
              {recap.part} rehearsal completed and saved. Turn on the microphone next time for
              phrase-by-phrase intonation feedback.
            </p>
            <div class="recap-actions">
              <div class="recap-secondary-row">
                <button type="button" class="btn btn-primary" onClick={props.onRunAgain}>
                  Run Again
                </button>
                {nextSundaySong && (
                  <button
                    type="button"
                    class="btn btn-brass"
                    onClick={() => props.onNextSundaySong(nextSundaySong.song_slug)}
                  >
                    Next Sunday Song
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
