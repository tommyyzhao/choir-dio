/** Window centers already include the detector delay. Keep the existing route
 * allowance once. The actual input latency is not exposed by Web Audio. */
export function scoreTime(centerSec: number, outputSec = 0) {
  return centerSec - outputSec - 0.045;
}

/** Relate two independent running audio contexts without using rAF or message arrival as note time.
 * Short term quantization noise is averaged. Restart after interruptions or route changes. */
export class CaptureClock {
  private offset = Number.NaN;
  private last = -1;
  reset() {
    this.offset = Number.NaN;
    this.last = -1;
  }
  map(center: number, captureNow: number, playNow: number) {
    const observed = playNow - captureNow;
    if (!Number.isFinite(this.offset) || Math.abs(observed - this.offset) > 0.05) {
      this.offset = observed;
      this.last = -1;
    } else this.offset += (observed - this.offset) * 0.02;
    this.last = Math.max(this.last, center + this.offset);
    return this.last;
  }
}
