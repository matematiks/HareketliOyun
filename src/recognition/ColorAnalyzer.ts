import type { ColorProfile } from "../core/TrackingState.ts";

export interface HSV {
  h: number; // 0..360
  s: number; // 0..1
  v: number; // 0..1
}

export const HUE_BINS = 18;
export const SAT_BINS = 8;
export const VAL_BINS = 4;
export const HISTOGRAM_SIZE = HUE_BINS * SAT_BINS + VAL_BINS;

export function rgbToHsv(r: number, g: number, b: number): HSV {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;

  let h = 0;
  if (d > 1e-6) {
    if (max === rn) {
      h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    } else if (max === gn) {
      h = ((bn - rn) / d + 2) * 60;
    } else {
      h = ((rn - gn) / d + 4) * 60;
    }
  }

  const s = max === 0 ? 0 : d / max;
  const v = max;
  return { h: (h + 360) % 360, s, v };
}

/**
 * Soft YCbCr + HSV skin-tone likelihood in [0, 1].
 * Used as an auxiliary signal (never as an unconditional pixel eraser, so red/orange/wood/tan objects are preserved).
 */
export function skinLikelihood(r: number, g: number, b: number): number {
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  if (cb < 77 || cb > 127 || cr < 133 || cr > 173) {
    return 0;
  }
  const { h, s, v } = rgbToHsv(r, g, b);
  if (!((h <= 45 || h >= 335) && s >= 0.15 && s <= 0.72 && v >= 0.2)) {
    return 0;
  }
  // Peak likelihood near center of YCbCr skin cluster
  const cbDist = Math.abs(cb - 102) / 25;
  const crDist = Math.abs(cr - 153) / 20;
  return Math.max(0, Math.min(1, 1 - 0.5 * (cbDist + crDist)));
}

export function isLikelySkinPixel(r: number, g: number, b: number): boolean {
  return skinLikelihood(r, g, b) > 0.4;
}

export class ColorAnalyzer {
  /**
   * Builds a normalized color histogram + dominant HSV profile from an ImageData region,
   * optionally restricted to pixels where mask[idx] === 1.
   */
  public static extractProfile(
    data: Uint8ClampedArray,
    width: number,
    height: number,
    roi: { x: number; y: number; w: number; h: number },
    mask?: Uint8Array
  ): { histogram: Float32Array; dominant: ColorProfile } {
    const histogram = new Float32Array(HISTOGRAM_SIZE);
    let totalWeight = 0;

    let sinSum = 0;
    let cosSum = 0;
    let satSum = 0;
    let valSum = 0;
    let chromaticWeight = 0;

    const x0 = Math.max(0, Math.floor(roi.x));
    const y0 = Math.max(0, Math.floor(roi.y));
    const x1 = Math.min(width, Math.ceil(roi.x + roi.w));
    const y1 = Math.min(height, Math.ceil(roi.y + roi.h));

    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const pixelIdx = y * width + x;
        if (mask && mask[pixelIdx] === 0) continue;

        const i = pixelIdx * 4;
        const r = data[i] ?? 0;
        const g = data[i + 1] ?? 0;
        const b = data[i + 2] ?? 0;

        const { h, s, v } = rgbToHsv(r, g, b);

        if (s < 0.18 || v < 0.15) {
          // Achromatic bucket (white / gray / black objects like pens, cups, balls)
          const vBin = Math.min(VAL_BINS - 1, Math.floor(v * VAL_BINS));
          const idx = HUE_BINS * SAT_BINS + vBin;
          histogram[idx] = (histogram[idx] ?? 0) + 1;
        } else {
          const hBin = Math.min(HUE_BINS - 1, Math.floor((h / 360) * HUE_BINS));
          const sBin = Math.min(SAT_BINS - 1, Math.floor(s * SAT_BINS));
          const idx = hBin * SAT_BINS + sBin;
          histogram[idx] = (histogram[idx] ?? 0) + 1;

          const rad = (h * Math.PI) / 180;
          const w = s * v;
          sinSum += Math.sin(rad) * w;
          cosSum += Math.cos(rad) * w;
          chromaticWeight += w;
        }

        satSum += s;
        valSum += v;
        totalWeight += 1;
      }
    }

    if (totalWeight > 0) {
      for (let k = 0; k < histogram.length; k++) {
        histogram[k] = (histogram[k] ?? 0) / totalWeight;
      }
    }

    let dominantHue = 0;
    if (chromaticWeight > 1e-5) {
      dominantHue = ((Math.atan2(sinSum, cosSum) * 180) / Math.PI + 360) % 360;
    }

    return {
      histogram,
      dominant: {
        dominantHue: Math.round(dominantHue),
        dominantSaturation:
          totalWeight > 0 ? Number((satSum / totalWeight).toFixed(3)) : 0,
        dominantValue:
          totalWeight > 0 ? Number((valSum / totalWeight).toFixed(3)) : 0,
      },
    };
  }

  /**
   * Bhattacharyya coefficient in [0, 1] where 1 means identical color distributions.
   */
  public static compareHistograms(a: Float32Array, b: Float32Array): number {
    const len = Math.min(a.length, b.length);
    let sum = 0;
    for (let i = 0; i < len; i++) {
      sum += Math.sqrt((a[i] ?? 0) * (b[i] ?? 0));
    }
    return Math.max(0, Math.min(1, sum));
  }
}
