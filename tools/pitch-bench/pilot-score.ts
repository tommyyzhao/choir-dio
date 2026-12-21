export const melody = [0, 2, 5, 4, 2, 0];
export const beatSec = 0.8;
export const delayMs = 24 * 3600 * 1000;

// Sample the middle half of each beat at ten fixed instants. Device callback
// frequency, missed pitches, long sustained notes and late starts cannot change the denominator.
export class PilotScore {
  private distances = new Float64Array(10 * melody.length).fill(0.025);
  private errors = new Float64Array(this.distances.length).fill(Number.NaN);
  observe(beat: number, midi: number | null, tonic: number) {
    const i = Math.floor(beat);
    const local = beat - i;
    const slot = Math.floor((local - 0.25) * 20);
    const step = melody[i];
    if (step === undefined || slot < 0 || slot >= 10) return;
    const j = i * 10 + slot;
    const distance = Math.abs(local - (0.275 + slot * 0.05));
    if (distance >= (this.distances[j] as number)) return;
    this.distances[j] = distance;
    this.errors[j] = midi === null ? Number.NaN : Math.abs((midi - tonic - step) * 100);
  }
  summary() {
    const errors = this.errors.filter(Number.isFinite).sort();
    return {
      time: Date.now(),
      within: errors.filter((e) => e <= 50).length,
      voiced: errors.length,
      total: this.errors.length,
      median: errors.length
        ? Math.round(
            ((errors[Math.floor(errors.length / 2)] as number) +
              (errors[Math.floor((errors.length - 1) / 2)] as number)) /
              2,
          )
        : null,
    };
  }
}
