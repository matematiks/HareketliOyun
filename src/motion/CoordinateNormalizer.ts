import type { NormalizedBoundingBox } from "../core/TrackingState.ts";

export class CoordinateNormalizer {
  public static clamp01(v: number): number {
    if (!Number.isFinite(v)) return 0;
    return Math.max(0, Math.min(1, v));
  }

  public static normalizeBbox(bbox: NormalizedBoundingBox): NormalizedBoundingBox {
    const width = Math.max(0.01, Math.min(1, bbox.width));
    const height = Math.max(0.01, Math.min(1, bbox.height));
    const x = Math.max(0, Math.min(1 - width, bbox.x));
    const y = Math.max(0, Math.min(1 - height, bbox.y));
    return {
      x: Number(x.toFixed(4)),
      y: Number(y.toFixed(4)),
      width: Number(width.toFixed(4)),
      height: Number(height.toFixed(4)),
    };
  }

  public static centerOf(bbox: NormalizedBoundingBox): { x: number; y: number } {
    return {
      x: this.clamp01(bbox.x + bbox.width / 2),
      y: this.clamp01(bbox.y + bbox.height / 2),
    };
  }

  public static mirrorX(xNorm: number): number {
    return this.clamp01(1 - xNorm);
  }

  public static pixelToNormalized(
    px: { x: number; y: number; width: number; height: number },
    frameWidth: number,
    frameHeight: number
  ): NormalizedBoundingBox {
    return this.normalizeBbox({
      x: px.x / Math.max(1, frameWidth),
      y: px.y / Math.max(1, frameHeight),
      width: px.width / Math.max(1, frameWidth),
      height: px.height / Math.max(1, frameHeight),
    });
  }
}
