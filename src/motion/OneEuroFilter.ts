/**
 * Adaptive One Euro Filter for low-jitter, low-latency 1D signal smoothing.
 */
export class OneEuroFilter {
  private minCutoff: number;
  private beta: number;
  private dCutoff: number;
  private prevValue: number | null = null;
  private prevDerivative = 0;
  private prevTimestamp: number | null = null;

  constructor(minCutoff = 1.2, beta = 0.04, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  public setParameters(minCutoff: number, beta: number, dCutoff: number): void {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  public reset(): void {
    this.prevValue = null;
    this.prevDerivative = 0;
    this.prevTimestamp = null;
  }

  public filter(value: number, timestampMs: number): number {
    if (this.prevValue === null || this.prevTimestamp === null) {
      this.prevValue = value;
      this.prevTimestamp = timestampMs;
      this.prevDerivative = 0;
      return value;
    }

    const dt = Math.max(1e-4, (timestampMs - this.prevTimestamp) / 1000);
    const dx = (value - this.prevValue) / dt;
    const alphaD = this.alpha(this.dCutoff, dt);
    const filteredDx = alphaD * dx + (1 - alphaD) * this.prevDerivative;

    const cutoff = this.minCutoff + this.beta * Math.abs(filteredDx);
    const alpha = this.alpha(cutoff, dt);
    const filtered = alpha * value + (1 - alpha) * this.prevValue;

    this.prevValue = filtered;
    this.prevDerivative = filteredDx;
    this.prevTimestamp = timestampMs;

    return filtered;
  }

  private alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
}

export class BboxOneEuroFilter {
  private fx = new OneEuroFilter(1.4, 0.06, 1.0);
  private fy = new OneEuroFilter(1.4, 0.06, 1.0);
  private fw = new OneEuroFilter(0.9, 0.02, 1.0);
  private fh = new OneEuroFilter(0.9, 0.02, 1.0);

  public reset(): void {
    this.fx.reset();
    this.fy.reset();
    this.fw.reset();
    this.fh.reset();
  }

  public filter(
    bbox: { x: number; y: number; width: number; height: number },
    timestampMs: number
  ): { x: number; y: number; width: number; height: number } {
    return {
      x: this.fx.filter(bbox.x, timestampMs),
      y: this.fy.filter(bbox.y, timestampMs),
      width: this.fw.filter(bbox.width, timestampMs),
      height: this.fh.filter(bbox.height, timestampMs),
    };
  }
}
