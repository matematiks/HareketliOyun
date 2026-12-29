import type { NormalizedBoundingBox } from "../core/TrackingState.ts";

export interface OpticalFlowResult {
  dx: number; // normalized
  dy: number; // normalized
  scaleFactor: number;
  angleDeltaDeg: number;
  inlierRatio: number;
  pyramidLevels: number;
  valid: boolean;
}

interface GrayLevel {
  data: Float32Array;
  width: number;
  height: number;
}

/**
 * Adaptive Pyramidal Lucas-Kanade optical flow tracker with RANSAC-based
 * translation, scale, and rotation (angleDeltaDeg) estimation.
 */
export class OpticalFlowTracker {
  private prevPyramid: GrayLevel[] | null = null;
  private prevWidth = 0;
  private prevHeight = 0;

  public reset(): void {
    this.prevPyramid = null;
  }

  public updateFrame(imageData: ImageData): void {
    const levels = this.selectPyramidDepth(imageData.width, imageData.height, 0.25);
    this.prevPyramid = this.buildPyramid(imageData, levels);
    this.prevWidth = imageData.width;
    this.prevHeight = imageData.height;
  }

  public track(
    currImageData: ImageData,
    prevBbox: NormalizedBoundingBox
  ): OpticalFlowResult {
    const { width, height } = currImageData;
    const minBoxDim = Math.min(prevBbox.width * width, prevBbox.height * height);
    const levels = this.selectPyramidDepth(width, height, minBoxDim / Math.max(1, width));
    const currPyramid = this.buildPyramid(currImageData, levels);

    if (
      !this.prevPyramid ||
      this.prevWidth !== width ||
      this.prevHeight !== height ||
      this.prevPyramid.length !== currPyramid.length
    ) {
      this.prevPyramid = currPyramid;
      this.prevWidth = width;
      this.prevHeight = height;
      return {
        dx: 0,
        dy: 0,
        scaleFactor: 1,
        angleDeltaDeg: 0,
        inlierRatio: 0,
        pyramidLevels: levels,
        valid: false,
      };
    }

    const bx = prevBbox.x * width;
    const by = prevBbox.y * height;
    const bw = Math.max(8, prevBbox.width * width);
    const bh = Math.max(8, prevBbox.height * height);

    const gridN = 4;
    const trackedPairs: Array<{ x: number; y: number; vx: number; vy: number }> = [];

    for (let gy = 0; gy < gridN; gy++) {
      for (let gx = 0; gx < gridN; gx++) {
        const px = Math.round(bx + ((gx + 0.5) / gridN) * bw);
        const py = Math.round(by + ((gy + 0.5) / gridN) * bh);
        if (px < 4 || px >= width - 4 || py < 4 || py >= height - 4) continue;

        const flow = this.trackPointPyramidal(this.prevPyramid, currPyramid, px, py);
        if (flow) {
          trackedPairs.push({ x: px, y: py, vx: flow.vx, vy: flow.vy });
        }
      }
    }

    this.prevPyramid = currPyramid;
    this.prevWidth = width;
    this.prevHeight = height;

    if (trackedPairs.length < 4) {
      return {
        dx: 0,
        dy: 0,
        scaleFactor: 1,
        angleDeltaDeg: 0,
        inlierRatio: 0,
        pyramidLevels: levels,
        valid: false,
      };
    }

    // RANSAC similarity transform (translation + scale + rotation)
    const cx = bx + bw / 2;
    const cy = by + bh / 2;
    const ransac = this.estimateSimilarityRansac(trackedPairs, cx, cy);

    if (!ransac.valid) {
      return {
        dx: ransac.tx / width,
        dy: ransac.ty / height,
        scaleFactor: 1,
        angleDeltaDeg: 0,
        inlierRatio: ransac.inlierRatio,
        pyramidLevels: levels,
        valid: false,
      };
    }

    return {
      dx: ransac.tx / width,
      dy: ransac.ty / height,
      scaleFactor: Math.max(0.88, Math.min(1.12, ransac.scale)),
      angleDeltaDeg: Number(ransac.angleDeg.toFixed(2)),
      inlierRatio: ransac.inlierRatio,
      pyramidLevels: levels,
      valid: true,
    };
  }

  private selectPyramidDepth(
    width: number,
    height: number,
    relSize: number
  ): number {
    if (width >= 240 && height >= 180 && relSize >= 0.12) {
      return 3;
    }
    if (width >= 120 && height >= 90) {
      return 2;
    }
    return 1;
  }

  private buildPyramid(imageData: ImageData, levels: number): GrayLevel[] {
    const { width, height, data } = imageData;
    const base = new Float32Array(width * height);
    for (let i = 0; i < width * height; i++) {
      const p = i * 4;
      base[i] =
        0.299 * (data[p] ?? 0) +
        0.587 * (data[p + 1] ?? 0) +
        0.114 * (data[p + 2] ?? 0);
    }

    const pyramid: GrayLevel[] = [{ data: base, width, height }];
    for (let l = 1; l < levels; l++) {
      const prev = pyramid[l - 1]!;
      const nw = Math.max(8, Math.floor(prev.width / 2));
      const nh = Math.max(8, Math.floor(prev.height / 2));
      const down = new Float32Array(nw * nh);

      for (let y = 0; y < nh; y++) {
        const sy = Math.min(prev.height - 2, y * 2);
        for (let x = 0; x < nw; x++) {
          const sx = Math.min(prev.width - 2, x * 2);
          const idx = sy * prev.width + sx;
          down[y * nw + x] =
            0.25 *
            ((prev.data[idx] ?? 0) +
              (prev.data[idx + 1] ?? 0) +
              (prev.data[idx + prev.width] ?? 0) +
              (prev.data[idx + prev.width + 1] ?? 0));
        }
      }
      pyramid.push({ data: down, width: nw, height: nh });
    }
    return pyramid;
  }

  private trackPointPyramidal(
    prevPyr: GrayLevel[],
    currPyr: GrayLevel[],
    px: number,
    py: number
  ): { vx: number; vy: number } | null {
    let gx = 0;
    let gy = 0;

    for (let l = prevPyr.length - 1; l >= 0; l--) {
      const prev = prevPyr[l]!;
      const curr = currPyr[l]!;
      const scale = 1 / (1 << l);
      const lx = px * scale;
      const ly = py * scale;

      if (l < prevPyr.length - 1) {
        gx *= 2;
        gy *= 2;
      }

      // 2 iterative refinements per level
      for (let iter = 0; iter < 2; iter++) {
        const delta = this.lucasKanadeStep(prev, curr, lx, ly, gx, gy);
        if (!delta) break;
        gx += delta.dvx;
        gy += delta.dvy;
      }
    }

    const maxMotion = Math.max(24, prevPyr[0]!.width * 0.22);
    if (!Number.isFinite(gx) || !Number.isFinite(gy) || Math.hypot(gx, gy) > maxMotion) {
      return null;
    }
    return { vx: gx, vy: gy };
  }

  private lucasKanadeStep(
    prev: GrayLevel,
    curr: GrayLevel,
    px: number,
    py: number,
    guessX: number,
    guessY: number
  ): { dvx: number; dvy: number } | null {
    const halfWin = 3;
    let sumIx2 = 0;
    let sumIy2 = 0;
    let sumIxIy = 0;
    let sumIxIt = 0;
    let sumIyIt = 0;

    for (let dy = -halfWin; dy <= halfWin; dy++) {
      const y = Math.round(py + dy);
      if (y <= 0 || y >= prev.height - 1) continue;
      for (let dx = -halfWin; dx <= halfWin; dx++) {
        const x = Math.round(px + dx);
        if (x <= 0 || x >= prev.width - 1) continue;

        const idx = y * prev.width + x;
        const ix = ((prev.data[idx + 1] ?? 0) - (prev.data[idx - 1] ?? 0)) * 0.5;
        const iy =
          ((prev.data[idx + prev.width] ?? 0) - (prev.data[idx - prev.width] ?? 0)) *
          0.5;

        const currVal = this.sampleBilinear(curr, x + guessX, y + guessY);
        const it = currVal - (prev.data[idx] ?? 0);

        sumIx2 += ix * ix;
        sumIy2 += iy * iy;
        sumIxIy += ix * iy;
        sumIxIt += ix * it;
        sumIyIt += iy * it;
      }
    }

    const det = sumIx2 * sumIy2 - sumIxIy * sumIxIy;
    if (Math.abs(det) < 1e-2) {
      return null;
    }

    const dvx = (-sumIy2 * sumIxIt + sumIxIy * sumIyIt) / det;
    const dvy = (sumIxIy * sumIxIt - sumIx2 * sumIyIt) / det;
    if (!Number.isFinite(dvx) || !Number.isFinite(dvy)) return null;
    return { dvx, dvy };
  }

  private sampleBilinear(level: GrayLevel, x: number, y: number): number {
    const cx = Math.max(0, Math.min(level.width - 1.001, x));
    const cy = Math.max(0, Math.min(level.height - 1.001, y));
    const x0 = Math.floor(cx);
    const y0 = Math.floor(cy);
    const fx = cx - x0;
    const fy = cy - y0;
    const idx = y0 * level.width + x0;

    const v00 = level.data[idx] ?? 0;
    const v10 = level.data[idx + 1] ?? v00;
    const v01 = level.data[idx + level.width] ?? v00;
    const v11 = level.data[idx + level.width + 1] ?? v00;

    return (
      v00 * (1 - fx) * (1 - fy) +
      v10 * fx * (1 - fy) +
      v01 * (1 - fx) * fy +
      v11 * fx * fy
    );
  }

  private estimateSimilarityRansac(
    points: Array<{ x: number; y: number; vx: number; vy: number }>,
    cx: number,
    cy: number
  ): {
    valid: boolean;
    tx: number;
    ty: number;
    scale: number;
    angleDeg: number;
    inlierRatio: number;
  } {
    const n = points.length;
    let bestInliers: typeof points = [];
    let bestA = 1;
    let bestB = 0;
    let bestTx = 0;
    let bestTy = 0;

    // Deterministic 2-point pair sampling across up to 28 pairs
    const maxPairs = Math.min(28, (n * (n - 1)) / 2);
    let tried = 0;

    for (let i = 0; i < n && tried < maxPairs; i++) {
      for (let j = i + 1; j < n && tried < maxPairs; j++) {
        tried++;
        const p1 = points[i]!;
        const p2 = points[j]!;

        const dx0 = p2.x - p1.x;
        const dy0 = p2.y - p1.y;
        const len0Sq = dx0 * dx0 + dy0 * dy0;
        if (len0Sq < 16) continue;

        const q1x = p1.x + p1.vx;
        const q1y = p1.y + p1.vy;
        const q2x = p2.x + p2.vx;
        const q2y = p2.y + p2.vy;

        const dx1 = q2x - q1x;
        const dy1 = q2y - q1y;

        // Similarity params: a = s*cos(theta), b = s*sin(theta)
        const a = (dx0 * dx1 + dy0 * dy1) / len0Sq;
        const b = (dx0 * dy1 - dy0 * dx1) / len0Sq;
        const s = Math.hypot(a, b);
        if (s < 0.8 || s > 1.25) continue;

        // Center-relative translation
        const p1rx = p1.x - cx;
        const p1ry = p1.y - cy;
        const tx = q1x - (cx + a * p1rx - b * p1ry);
        const ty = q1y - (cy + b * p1rx + a * p1ry);

        const inliers = points.filter((p) => {
          const rx = p.x - cx;
          const ry = p.y - cy;
          const predX = cx + a * rx - b * ry + tx;
          const predY = cy + b * rx + a * ry + ty;
          const err = Math.hypot(predX - (p.x + p.vx), predY - (p.y + p.vy));
          return err <= 3.2;
        });

        if (inliers.length > bestInliers.length) {
          bestInliers = inliers;
          bestA = a;
          bestB = b;
          bestTx = tx;
          bestTy = ty;
        }
      }
    }

    const inlierRatio = bestInliers.length / n;
    if (bestInliers.length < 3 || inlierRatio < 0.35) {
      // Fallback to median translation if rigid rotation hypothesis had too few points
      const vxs = points.map((d) => d.vx).sort((a, b) => a - b);
      const vys = points.map((d) => d.vy).sort((a, b) => a - b);
      return {
        valid: false,
        tx: vxs[Math.floor(vxs.length / 2)] ?? 0,
        ty: vys[Math.floor(vys.length / 2)] ?? 0,
        scale: 1,
        angleDeg: 0,
        inlierRatio,
      };
    }

    const scale = Math.hypot(bestA, bestB);
    const angleDeg = (Math.atan2(bestB, bestA) * 180) / Math.PI;

    return {
      valid: true,
      tx: bestTx,
      ty: bestTy,
      scale,
      angleDeg,
      inlierRatio,
    };
  }
}
