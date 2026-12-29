export interface KeypointDescriptor {
  /** Normalized position within the object ROI [0, 1] */
  nx: number;
  ny: number;
  /** 32-bit binary descriptor (2 words = 64 bits) */
  desc0: number;
  desc1: number;
}

export interface AppearanceFeatures {
  /** 24x24 zero-mean unit-variance grayscale template */
  template: Float32Array;
  templateSize: number;
  /** 8-bin Sobel edge orientation histogram (normalized) */
  edgeHistogram: Float32Array;
  /** Aspect ratio (width / height) */
  aspectRatio: number;
  /** Local corner keypoints with 64-bit binary descriptors */
  keypoints: KeypointDescriptor[];
}

const TEMPLATE_SIZE = 24;

// Fixed deterministic sampling pairs in [-4, 4] for 64-bit BRIEF-style descriptor
const BRIEF_PAIRS: Array<[number, number, number, number]> = Array.from(
  { length: 64 },
  (_, idx) => {
    const a1 = ((idx * 37 + 11) % 9) - 4;
    const b1 = ((idx * 53 + 7) % 9) - 4;
    const a2 = ((idx * 71 + 19) % 9) - 4;
    const b2 = ((idx * 97 + 3) % 9) - 4;
    return [a1, b1, a2, b2];
  }
);

export class FeatureExtractor {
  public static extract(
    data: Uint8ClampedArray,
    width: number,
    height: number,
    roi: { x: number; y: number; w: number; h: number }
  ): AppearanceFeatures {
    const rx = Math.max(0, Math.floor(roi.x));
    const ry = Math.max(0, Math.floor(roi.y));
    const rw = Math.max(4, Math.min(width - rx, Math.floor(roi.w)));
    const rh = Math.max(4, Math.min(height - ry, Math.floor(roi.h)));

    // 1. Build 24x24 zero-mean normalized template
    const template = new Float32Array(TEMPLATE_SIZE * TEMPLATE_SIZE);
    let sum = 0;
    for (let ty = 0; ty < TEMPLATE_SIZE; ty++) {
      const sy = Math.min(height - 1, ry + Math.floor(((ty + 0.5) / TEMPLATE_SIZE) * rh));
      for (let tx = 0; tx < TEMPLATE_SIZE; tx++) {
        const sx = Math.min(width - 1, rx + Math.floor(((tx + 0.5) / TEMPLATE_SIZE) * rw));
        const idx = (sy * width + sx) * 4;
        const luma =
          0.299 * (data[idx] ?? 0) +
          0.587 * (data[idx + 1] ?? 0) +
          0.114 * (data[idx + 2] ?? 0);
        template[ty * TEMPLATE_SIZE + tx] = luma;
        sum += luma;
      }
    }

    const mean = sum / template.length;
    let sqSum = 0;
    for (let i = 0; i < template.length; i++) {
      const v = (template[i] ?? 0) - mean;
      template[i] = v;
      sqSum += v * v;
    }
    const norm = Math.sqrt(sqSum) || 1;
    for (let i = 0; i < template.length; i++) {
      template[i] = (template[i] ?? 0) / norm;
    }

    // 2. 8-bin Sobel edge orientation histogram
    const edgeHistogram = new Float32Array(8);
    let edgeTotal = 0;
    const lumaAt = (x: number, y: number): number => {
      const cx = Math.max(0, Math.min(width - 1, x));
      const cy = Math.max(0, Math.min(height - 1, y));
      const i = (cy * width + cx) * 4;
      return (
        0.299 * (data[i] ?? 0) +
        0.587 * (data[i + 1] ?? 0) +
        0.114 * (data[i + 2] ?? 0)
      );
    };

    const stepX = Math.max(1, Math.floor(rw / 24));
    const stepY = Math.max(1, Math.floor(rh / 24));

    for (let y = ry + 1; y < ry + rh - 1; y += stepY) {
      for (let x = rx + 1; x < rx + rw - 1; x += stepX) {
        const gx =
          -lumaAt(x - 1, y - 1) +
          lumaAt(x + 1, y - 1) -
          2 * lumaAt(x - 1, y) +
          2 * lumaAt(x + 1, y) -
          lumaAt(x - 1, y + 1) +
          lumaAt(x + 1, y + 1);
        const gy =
          -lumaAt(x - 1, y - 1) -
          2 * lumaAt(x, y - 1) -
          lumaAt(x + 1, y - 1) +
          lumaAt(x - 1, y + 1) +
          2 * lumaAt(x, y + 1) +
          lumaAt(x + 1, y + 1);
        const mag = Math.hypot(gx, gy);
        if (mag > 18) {
          const angle = ((Math.atan2(gy, gx) * 180) / Math.PI + 180) % 180;
          const bin = Math.min(7, Math.floor((angle / 180) * 8));
          edgeHistogram[bin] = (edgeHistogram[bin] ?? 0) + mag;
          edgeTotal += mag;
        }
      }
    }

    if (edgeTotal > 0) {
      for (let b = 0; b < 8; b++) {
        edgeHistogram[b] = (edgeHistogram[b] ?? 0) / edgeTotal;
      }
    }

    // 3. Local corner keypoints + 64-bit BRIEF descriptors
    const keypoints = this.extractKeypoints(lumaAt, rx, ry, rw, rh, 24);

    return {
      template,
      templateSize: TEMPLATE_SIZE,
      edgeHistogram,
      aspectRatio: rw / rh,
      keypoints,
    };
  }

  private static extractKeypoints(
    lumaAt: (x: number, y: number) => number,
    rx: number,
    ry: number,
    rw: number,
    rh: number,
    maxPoints: number
  ): KeypointDescriptor[] {
    const candidates: Array<{ x: number; y: number; score: number }> = [];
    const margin = 5;
    if (rw <= margin * 2 || rh <= margin * 2) return [];

    const stride = Math.max(2, Math.floor(Math.min(rw, rh) / 14));

    for (let y = ry + margin; y < ry + rh - margin; y += stride) {
      for (let x = rx + margin; x < rx + rw - margin; x += stride) {
        const c = lumaAt(x, y);
        const dx = Math.abs(lumaAt(x + 2, y) - lumaAt(x - 2, y));
        const dy = Math.abs(lumaAt(x, y + 2) - lumaAt(x, y - 2));
        const d1 = Math.abs(lumaAt(x + 2, y + 2) - c);
        const d2 = Math.abs(lumaAt(x - 2, y - 2) - c);
        const score = Math.min(dx, dy) + 0.5 * Math.min(d1, d2);
        if (score > 16) {
          candidates.push({ x, y, score });
        }
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const selected = candidates.slice(0, maxPoints);

    return selected.map((pt) => {
      let desc0 = 0;
      let desc1 = 0;
      for (let bit = 0; bit < 64; bit++) {
        const [dx1, dy1, dx2, dy2] = BRIEF_PAIRS[bit]!;
        const v1 = lumaAt(pt.x + dx1, pt.y + dy1);
        const v2 = lumaAt(pt.x + dx2, pt.y + dy2);
        if (v1 < v2) {
          if (bit < 32) {
            desc0 |= 1 << bit;
          } else {
            desc1 |= 1 << (bit - 32);
          }
        }
      }
      return {
        nx: (pt.x - rx) / rw,
        ny: (pt.y - ry) / rh,
        desc0,
        desc1,
      };
    });
  }

  public static compareTemplates(a: Float32Array, b: Float32Array): number {
    const len = Math.min(a.length, b.length);
    let dot = 0;
    for (let i = 0; i < len; i++) {
      dot += (a[i] ?? 0) * (b[i] ?? 0);
    }
    return Math.max(0, Math.min(1, (dot + 1) * 0.5));
  }

  public static compareEdgeHistograms(a: Float32Array, b: Float32Array): number {
    let sum = 0;
    for (let i = 0; i < 8; i++) {
      sum += Math.sqrt((a[i] ?? 0) * (b[i] ?? 0));
    }
    return Math.max(0, Math.min(1, sum));
  }

  public static compareKeypoints(
    a: KeypointDescriptor[],
    b: KeypointDescriptor[]
  ): number {
    if (a.length === 0 || b.length === 0) return 0;
    let matched = 0;
    for (const kpA of a) {
      let bestDist = 64;
      for (const kpB of b) {
        const dist =
          popcount32(kpA.desc0 ^ kpB.desc0) + popcount32(kpA.desc1 ^ kpB.desc1);
        if (dist < bestDist) bestDist = dist;
      }
      if (bestDist <= 18) {
        matched++;
      }
    }
    return matched / Math.max(1, Math.min(a.length, b.length));
  }
}

function popcount32(n: number): number {
  let x = n >>> 0;
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}
