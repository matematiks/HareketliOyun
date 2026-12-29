export class VelocityEstimator {
  private prevX: number | null = null;
  private prevY: number | null = null;
  private prevTimeMs: number | null = null;
  private vx = 0;
  private vy = 0;

  public reset(): void {
    this.prevX = null;
    this.prevY = null;
    this.prevTimeMs = null;
    this.vx = 0;
    this.vy = 0;
  }

  /**
   * Computes velocity in normalized coordinate units per second.
   */
  public update(x: number, y: number, timestampMs: number): { vx: number; vy: number } {
    if (this.prevX === null || this.prevY === null || this.prevTimeMs === null) {
      this.prevX = x;
      this.prevY = y;
      this.prevTimeMs = timestampMs;
      return { vx: 0, vy: 0 };
    }

    const dt = (timestampMs - this.prevTimeMs) / 1000;
    if (dt <= 1e-4) {
      return { vx: this.vx, vy: this.vy };
    }

    const instVx = (x - this.prevX) / dt;
    const instVy = (y - this.prevY) / dt;

    // Gentle exponential smoothing on velocity
    const alpha = 0.45;
    this.vx = this.vx * (1 - alpha) + instVx * alpha;
    this.vy = this.vy * (1 - alpha) + instVy * alpha;

    this.prevX = x;
    this.prevY = y;
    this.prevTimeMs = timestampMs;

    return {
      vx: Number(this.vx.toFixed(4)),
      vy: Number(this.vy.toFixed(4)),
    };
  }
}
