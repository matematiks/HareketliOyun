import type { NormalizedBoundingBox } from "../core/TrackingState.ts";
import { skinLikelihood } from "./ColorAnalyzer.ts";

export interface CandidateResult {
  detected: boolean;
  bbox: NormalizedBoundingBox | null;
  pixelRoi: { x: number; y: number; w: number; h: number } | null;
  /** Full-frame binary mask (1 = segmented object pixel inside target zone) */
  mask: Uint8Array;
  foregroundRatio: number;
  sharpness: number; // 0..1
  stability: number; // 0..1
  qualityScore: number; // 0..1
  rejectionReason: string | null;
}

export class CandidateDetector {
  private bgModel: Float32Array | null = null;
  private bgWidth = 0;
  private bgHeight = 0;
  private bgFrames = 0;
  private prevCentroid: { x: number; y: number } | null = null;
  private prevArea = 0;

  public resetBackground(): void {
    this.bgModel = null;
    this.bgFrames = 0;
    this.prevCentroid = null;
    this.prevArea = 0;
  }

  /**
   * Analyzes the target enrollment rectangle, separates foreground object from background & hands,
   * and evaluates image quality + stability.
   */
  public detect(
    imageData: ImageData,
    targetZone: NormalizedBoundingBox,
    sensitivity: number
  ): CandidateResult {
    const { width, height, data } = imageData;
    const rx = Math.max(0, Math.floor(targetZone.x * width));
    const ry = Math.max(0, Math.floor(targetZone.y * height));
    const rw = Math.max(8, Math.min(width - rx, Math.floor(targetZone.width * width)));
    const rh = Math.max(8, Math.min(height - ry, Math.floor(targetZone.height * height)));

    const totalPixels = width * height;
    const mask = new Uint8Array(totalPixels);

    if (!this.bgModel || this.bgWidth !== width || this.bgHeight !== height) {
      this.bgModel = new Float32Array(totalPixels * 3);
      for (let i = 0; i < totalPixels; i++) {
        this.bgModel[i * 3] = data[i * 4] ?? 0;
        this.bgModel[i * 3 + 1] = data[i * 4 + 1] ?? 0;
        this.bgModel[i * 3 + 2] = data[i * 4 + 2] ?? 0;
      }
      this.bgWidth = width;
      this.bgHeight = height;
      this.bgFrames = 1;

      return {
        detected: false,
        bbox: null,
        pixelRoi: null,
        mask,
        foregroundRatio: 0,
        sharpness: 0,
        stability: 0,
        qualityScore: 0,
        rejectionReason: "Calibrating background reference...",
      };
    }

    // Color difference threshold tuned by detectionSensitivity
    const diffThreshold = 44 - sensitivity * 20; // [24..42]
    const roiMask = new Uint8Array(rw * rh);
    const roiSkinProb = new Float32Array(rw * rh);
    let rawFgCount = 0;

    for (let ly = 0; ly < rh; ly++) {
      const y = ry + ly;
      for (let lx = 0; lx < rw; lx++) {
        const x = rx + lx;
        const pIdx = y * width + x;
        const dIdx = pIdx * 4;
        const bIdx = pIdx * 3;

        const r = data[dIdx] ?? 0;
        const g = data[dIdx + 1] ?? 0;
        const b = data[dIdx + 2] ?? 0;

        const dr = r - (this.bgModel[bIdx] ?? 0);
        const dg = g - (this.bgModel[bIdx + 1] ?? 0);
        const db = b - (this.bgModel[bIdx + 2] ?? 0);
        const dist = Math.sqrt(dr * dr + dg * dg + db * db);

        if (dist > diffThreshold) {
          const idx = ly * rw + lx;
          roiMask[idx] = 1;
          roiSkinProb[idx] = skinLikelihood(r, g, b);
          rawFgCount++;
        }
      }
    }

    const roiArea = rw * rh;
    const rawRatio = rawFgCount / roiArea;

    // If zone looks empty, gently adapt background model so lighting shifts don't trigger false positives
    if (rawRatio < 0.05) {
      const alpha = this.bgFrames < 15 ? 0.2 : 0.04;
      for (let ly = 0; ly < rh; ly++) {
        const y = ry + ly;
        for (let lx = 0; lx < rw; lx++) {
          const x = rx + lx;
          const pIdx = y * width + x;
          const dIdx = pIdx * 4;
          const bIdx = pIdx * 3;
          this.bgModel[bIdx] =
            (this.bgModel[bIdx] ?? 0) * (1 - alpha) + (data[dIdx] ?? 0) * alpha;
          this.bgModel[bIdx + 1] =
            (this.bgModel[bIdx + 1] ?? 0) * (1 - alpha) + (data[dIdx + 1] ?? 0) * alpha;
          this.bgModel[bIdx + 2] =
            (this.bgModel[bIdx + 2] ?? 0) * (1 - alpha) + (data[dIdx + 2] ?? 0) * alpha;
        }
      }
      this.bgFrames++;
      this.prevCentroid = null;
      this.prevArea = 0;

      return {
        detected: false,
        bbox: null,
        pixelRoi: null,
        mask,
        foregroundRatio: rawRatio,
        sharpness: 0,
        stability: 0,
        qualityScore: 0,
        rejectionReason: "Bring the object into the target area.",
      };
    }

    // Connected component labeling inside ROI to isolate the primary foreground object
    const component = this.extractLargestComponent(roiMask, rw, rh);
    if (!component || component.area < roiArea * 0.08) {
      return {
        detected: false,
        bbox: null,
        pixelRoi: null,
        mask,
        foregroundRatio: rawRatio,
        sharpness: 0,
        stability: 0,
        qualityScore: 0,
        rejectionReason: "Object too small or fragmented. Hold it clearly inside the target.",
      };
    }

    const fgRatio = component.area / roiArea;
    if (fgRatio > 0.9) {
      return {
        detected: false,
        bbox: null,
        pixelRoi: null,
        mask,
        foregroundRatio: fgRatio,
        sharpness: 0,
        stability: 0,
        qualityScore: 0,
        rejectionReason: "Object fills too much of the zone. Move slightly back.",
      };
    }

    // Write isolated object component into full-frame mask and compute soft skin ratio
    let skinProbSum = 0;
    for (let ly = 0; ly < rh; ly++) {
      const y = ry + ly;
      for (let lx = 0; lx < rw; lx++) {
        const lIdx = ly * rw + lx;
        if (component.mask[lIdx] === 1) {
          mask[y * width + (rx + lx)] = 1;
          skinProbSum += roiSkinProb[lIdx] ?? 0;
        }
      }
    }
    const avgSkinProb = component.area > 0 ? skinProbSum / component.area : 0;

    const objX = rx + component.minX;
    const objY = ry + component.minY;
    const objW = Math.max(4, component.maxX - component.minX + 1);
    const objH = Math.max(4, component.maxY - component.minY + 1);

    const bbox: NormalizedBoundingBox = {
      x: objX / width,
      y: objY / height,
      width: objW / width,
      height: objH / height,
    };

    // Sharpness via Laplacian variance on grayscale inside object bbox
    const sharpness = this.computeSharpness(data, width, objX, objY, objW, objH);

    // Stability against previous frame centroid & area
    const cx = objX + objW / 2;
    const cy = objY + objH / 2;
    let stability = 0.7;
    if (this.prevCentroid && this.prevArea > 0) {
      const dist = Math.hypot(cx - this.prevCentroid.x, cy - this.prevCentroid.y);
      const normDist = dist / Math.max(rw, rh);
      const areaDelta = Math.abs(component.area - this.prevArea) / this.prevArea;
      stability = Math.max(0, Math.min(1, 1 - normDist * 5 - areaDelta * 1.5));
    }
    this.prevCentroid = { x: cx, y: cy };
    this.prevArea = component.area;

    // Area sweet spot around 0.20..0.65
    const areaScore = fgRatio >= 0.15 && fgRatio <= 0.75 ? 1 : 0.65;
    const qualityScore = Math.max(
      0,
      Math.min(1, sharpness * 0.45 + stability * 0.35 + areaScore * 0.2)
    );

    const minSharpness = 0.15;
    let rejectionReason: string | null = null;
    if (avgSkinProb > 0.72 && sharpness < 0.14) {
      rejectionReason = "Mostly bare hand detected. Hold the object clearly inside the target.";
    } else if (sharpness < minSharpness) {
      rejectionReason = "Image is blurry. Hold the object steady.";
    } else if (stability < 0.35) {
      rejectionReason = "Hold the object steady inside the target area.";
    }

    return {
      detected: rejectionReason === null,
      bbox,
      pixelRoi: { x: objX, y: objY, w: objW, h: objH },
      mask,
      foregroundRatio: fgRatio,
      sharpness,
      stability,
      qualityScore,
      rejectionReason,
    };
  }

  private extractLargestComponent(
    roiMask: Uint8Array,
    rw: number,
    rh: number
  ): {
    mask: Uint8Array;
    area: number;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  } | null {
    const visited = new Uint8Array(rw * rh);
    const queue = new Int32Array(rw * rh);

    let bestPixels: number[] = [];
    let bestBounds = { minX: rw, minY: rh, maxX: 0, maxY: 0 };

    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        const start = y * rw + x;
        if (roiMask[start] !== 1 || visited[start] === 1) continue;

        let head = 0;
        let tail = 0;
        queue[tail++] = start;
        visited[start] = 1;

        const pixels: number[] = [];
        let minX = x;
        let maxX = x;
        let minY = y;
        let maxY = y;

        while (head < tail) {
          const idx = queue[head++]!;
          pixels.push(idx);
          const cx = idx % rw;
          const cy = (idx / rw) | 0;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          // 4-connected neighbors
          if (cx > 0 && roiMask[idx - 1] === 1 && visited[idx - 1] === 0) {
            visited[idx - 1] = 1;
            queue[tail++] = idx - 1;
          }
          if (cx + 1 < rw && roiMask[idx + 1] === 1 && visited[idx + 1] === 0) {
            visited[idx + 1] = 1;
            queue[tail++] = idx + 1;
          }
          if (cy > 0 && roiMask[idx - rw] === 1 && visited[idx - rw] === 0) {
            visited[idx - rw] = 1;
            queue[tail++] = idx - rw;
          }
          if (cy + 1 < rh && roiMask[idx + rw] === 1 && visited[idx + rw] === 0) {
            visited[idx + rw] = 1;
            queue[tail++] = idx + rw;
          }
        }

        if (pixels.length > bestPixels.length) {
          bestPixels = pixels;
          bestBounds = { minX, minY, maxX, maxY };
        }
      }
    }

    if (bestPixels.length === 0) return null;

    const outMask = new Uint8Array(rw * rh);
    for (const p of bestPixels) {
      outMask[p] = 1;
    }

    return {
      mask: outMask,
      area: bestPixels.length,
      ...bestBounds,
    };
  }

  private computeSharpness(
    data: Uint8ClampedArray,
    width: number,
    rx: number,
    ry: number,
    rw: number,
    rh: number
  ): number {
    if (rw < 4 || rh < 4) return 0;
    let sum = 0;
    let sumSq = 0;
    let count = 0;

    const luma = (x: number, y: number): number => {
      const i = (y * width + x) * 4;
      return 0.299 * (data[i] ?? 0) + 0.587 * (data[i + 1] ?? 0) + 0.114 * (data[i + 2] ?? 0);
    };

    for (let y = ry + 1; y < ry + rh - 1; y += 2) {
      for (let x = rx + 1; x < rx + rw - 1; x += 2) {
        const lap =
          4 * luma(x, y) -
          luma(x - 1, y) -
          luma(x + 1, y) -
          luma(x, y - 1) -
          luma(x, y + 1);
        sum += lap;
        sumSq += lap * lap;
        count++;
      }
    }

    if (count === 0) return 0;
    const mean = sum / count;
    const variance = Math.max(0, sumSq / count - mean * mean);
    // Normalize Laplacian variance into [0, 1]
    return Math.max(0, Math.min(1, variance / 900));
  }
}
