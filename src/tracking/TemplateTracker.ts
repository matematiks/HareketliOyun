import type { NormalizedBoundingBox } from "../core/TrackingState.ts";
import { FeatureExtractor } from "../recognition/FeatureExtractor.ts";

export interface TemplateMatchResult {
  bbox: NormalizedBoundingBox;
  score: number; // 0..1
}

/**
 * Multi-scale local template matcher around a predicted bounding box.
 */
export class TemplateTracker {
  public matchLocal(
    imageData: ImageData,
    predictedBbox: NormalizedBoundingBox,
    referenceTemplate: Float32Array,
    searchRadiusNorm = 0.08,
    multiScale = true
  ): TemplateMatchResult {
    const { width, height, data } = imageData;
    const scales = multiScale ? [0.9, 1.0, 1.1] : [1.0];

    let bestScore = -1;
    let bestBbox: NormalizedBoundingBox = { ...predictedBbox };

    const radiusX = Math.max(4, Math.round(searchRadiusNorm * width));
    const radiusY = Math.max(4, Math.round(searchRadiusNorm * height));
    const step = Math.max(2, Math.round(Math.min(radiusX, radiusY) / 4));

    const baseCx = (predictedBbox.x + predictedBbox.width / 2) * width;
    const baseCy = (predictedBbox.y + predictedBbox.height / 2) * height;
    const baseW = predictedBbox.width * width;
    const baseH = predictedBbox.height * height;

    for (const s of scales) {
      const w = Math.max(8, Math.min(width * 0.85, baseW * s));
      const h = Math.max(8, Math.min(height * 0.85, baseH * s));

      for (let dy = -radiusY; dy <= radiusY; dy += step) {
        for (let dx = -radiusX; dx <= radiusX; dx += step) {
          const cx = baseCx + dx;
          const cy = baseCy + dy;
          const x = Math.max(0, Math.min(width - w, cx - w / 2));
          const y = Math.max(0, Math.min(height - h, cy - h / 2));

          const feat = FeatureExtractor.extract(data, width, height, { x, y, w, h });
          const score = FeatureExtractor.compareTemplates(
            feat.template,
            referenceTemplate
          );
          if (score > bestScore) {
            bestScore = score;
            bestBbox = {
              x: x / width,
              y: y / height,
              width: w / width,
              height: h / height,
            };
          }
        }
      }
    }

    return {
      bbox: bestBbox,
      score: Math.max(0, bestScore),
    };
  }
}
