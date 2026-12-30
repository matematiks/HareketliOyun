import type { TrackingConfig } from "../core/TrackingConfig.ts";
import type { NormalizedBoundingBox } from "../core/TrackingState.ts";
import { ColorAnalyzer } from "../recognition/ColorAnalyzer.ts";
import { EmbeddingExtractor } from "../recognition/EmbeddingExtractor.ts";
import { FeatureExtractor } from "../recognition/FeatureExtractor.ts";
import {
  syncActiveViewToProfile,
  type ObjectProfile,
  type ObjectViewProfile,
  type ProfileSample,
} from "./ObjectProfile.ts";

export interface ReIdCandidate {
  bbox: NormalizedBoundingBox;
  confidence: number;
  quality: number;
  matchedSampleIndex: number;
  matchedViewId: string | null;
}

export interface ReIdResult {
  found: boolean;
  reLocked: boolean;
  candidate: ReIdCandidate | null;
  searchTimeMs: number;
  rejectedDistractors: number;
  proposalCount: number;
  bestRawConfidence: number;
}

/**
 * Full-frame multi-view object re-identification engine.
 * Searches the entire frame across ALL enrolled views and their reference samples,
 * enforcing mandatory identity feature floors so distractors of either color are rejected.
 */
export class ReIdentifier {
  private pendingCandidate: ReIdCandidate | null = null;
  private consecutiveHits = 0;

  public reset(): void {
    this.pendingCandidate = null;
    this.consecutiveHits = 0;
  }

  public searchFullFrame(
    imageData: ImageData,
    profile: ObjectProfile,
    lastKnownBbox: NormalizedBoundingBox | null,
    config: TrackingConfig,
    embeddingExtractor: EmbeddingExtractor
  ): ReIdResult {
    const t0 = performance.now();
    const { width, height, data } = imageData;

    const baseW = lastKnownBbox?.width ?? profile.initialBbox.width;
    const baseH = lastKnownBbox?.height ?? profile.initialBbox.height;
    const scales = [0.75, 1.0, 1.25];

    const viewsToSearch: ObjectViewProfile[] = profile.views;
    const histTargets =
      viewsToSearch.length > 0
        ? viewsToSearch.map((v) => v.referenceHistogram)
        : [profile.referenceHistogram];

    // Step 1: Coarse full-frame grid scan across all view histograms
    const proposals: Array<{ bbox: NormalizedBoundingBox; coarseScore: number }> = [];
    const gridCols = 8;
    const gridRows = 6;

    for (const s of scales) {
      const wNorm = Math.max(0.06, Math.min(0.75, baseW * s));
      const hNorm = Math.max(0.06, Math.min(0.75, baseH * s));
      const rw = Math.max(6, Math.floor(wNorm * width));
      const rh = Math.max(6, Math.floor(hNorm * height));

      for (let gy = 0; gy < gridRows; gy++) {
        for (let gx = 0; gx < gridCols; gx++) {
          const cxNorm = (gx + 0.5) / gridCols;
          const cyNorm = (gy + 0.5) / gridRows;
          const xNorm = Math.max(0, Math.min(1 - wNorm, cxNorm - wNorm / 2));
          const yNorm = Math.max(0, Math.min(1 - hNorm, cyNorm - hNorm / 2));

          const rx = Math.floor(xNorm * width);
          const ry = Math.floor(yNorm * height);

          const { histogram } = ColorAnalyzer.extractProfile(data, width, height, {
            x: rx,
            y: ry,
            w: rw,
            h: rh,
          });

          let bestColorScore = 0;
          for (const targetHist of histTargets) {
            const c = ColorAnalyzer.compareHistograms(histogram, targetHist);
            if (c > bestColorScore) bestColorScore = c;
          }

          if (bestColorScore >= 0.45) {
            proposals.push({
              bbox: { x: xNorm, y: yNorm, width: wNorm, height: hNorm },
              coarseScore: bestColorScore,
            });
          }
        }
      }
    }

    // Include lastKnownBbox and initialBbox as direct proposals in case object returns near prior location
    const directBoxes: NormalizedBoundingBox[] = [];
    if (lastKnownBbox) directBoxes.push(lastKnownBbox);
    directBoxes.push(profile.initialBbox);
    for (const box of directBoxes) {
      const rx = Math.max(0, Math.floor(box.x * width));
      const ry = Math.max(0, Math.floor(box.y * height));
      const rw = Math.max(6, Math.min(width - rx, Math.floor(box.width * width)));
      const rh = Math.max(6, Math.min(height - ry, Math.floor(box.height * height)));
      const { histogram } = ColorAnalyzer.extractProfile(data, width, height, {
        x: rx,
        y: ry,
        w: rw,
        h: rh,
      });
      let bestColorScore = 0;
      for (const targetHist of histTargets) {
        const c = ColorAnalyzer.compareHistograms(histogram, targetHist);
        if (c > bestColorScore) bestColorScore = c;
      }
      if (bestColorScore >= 0.4) {
        proposals.push({ bbox: box, coarseScore: bestColorScore });
      }
    }

    proposals.sort((a, b) => b.coarseScore - a.coarseScore);

    // Refine top 2 coarse proposals with small spatial offsets (±4%) to overcome grid quantization for NCC alignment
    const refinedProposals: Array<{ bbox: NormalizedBoundingBox; coarseScore: number }> = [];
    const seenKeys = new Set<string>();
    const addUnique = (p: { bbox: NormalizedBoundingBox; coarseScore: number }) => {
      const key = `${Math.round(p.bbox.x * 50)}:${Math.round(p.bbox.y * 50)}:${Math.round(p.bbox.width * 50)}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        refinedProposals.push(p);
      }
    };

    for (const p of proposals.slice(0, 6)) {
      addUnique(p);
    }
    const offsets = [
      [-0.04, 0],
      [0.04, 0],
      [0, -0.04],
      [0, 0.04],
    ] as const;
    for (const seed of proposals.slice(0, 2)) {
      for (const [dx, dy] of offsets) {
        const nx = Math.max(0, Math.min(1 - seed.bbox.width, seed.bbox.x + dx));
        const ny = Math.max(0, Math.min(1 - seed.bbox.height, seed.bbox.y + dy));
        addUnique({
          bbox: { x: nx, y: ny, width: seed.bbox.width, height: seed.bbox.height },
          coarseScore: seed.coarseScore,
        });
      }
    }

    const topProposals = refinedProposals.slice(0, 12);

    // Step 2: Fine identity verification against ALL views & their frozen reference samples
    let bestCandidate: ReIdCandidate | null = null;
    let rejectedDistractors = 0;

    for (const prop of topProposals) {
      const roi = {
        x: Math.floor(prop.bbox.x * width),
        y: Math.floor(prop.bbox.y * height),
        w: Math.max(6, Math.floor(prop.bbox.width * width)),
        h: Math.max(6, Math.floor(prop.bbox.height * height)),
      };

      const feat = FeatureExtractor.extract(data, width, height, roi);
      const { histogram: propHist } = ColorAnalyzer.extractProfile(
        data,
        width,
        height,
        roi
      );

      let bestSampleScore = -1;
      let bestSampleIdx = 0;
      let bestViewId: string | null = null;
      let bestTemplate = 0;
      let bestEdge = 0;
      let bestKp = 0;
      let bestHasKpFloor = false;
      let bestHasEmbFloor = true;

      const viewEntries: Array<{
        viewId: string | null;
        samples: ProfileSample[];
        refHist: Float32Array;
        refEmb: Float32Array | null;
      }> =
        viewsToSearch.length > 0
          ? viewsToSearch.map((v) => ({
              viewId: v.viewId,
              samples: v.referenceSamples,
              refHist: v.referenceHistogram,
              refEmb: v.embedding,
            }))
          : [
              {
                viewId: null,
                samples: profile.referenceSamples,
                refHist: profile.referenceHistogram,
                refEmb: profile.referenceEmbedding,
              },
            ];

      let embVec: Float32Array | null = null;
      if (config.enableEmbeddingModel) {
        embVec = embeddingExtractor.extractEmbedding(imageData, roi);
      }

      for (const entry of viewEntries) {
        const viewColor = ColorAnalyzer.compareHistograms(propHist, entry.refHist);
        let embScore = 0;
        let hasEmb = false;
        if (embVec && entry.refEmb) {
          embScore = EmbeddingExtractor.cosineSimilarity(embVec, entry.refEmb);
          hasEmb = true;
        }

        if (entry.samples.length === 0) {
          const tScore = FeatureExtractor.compareTemplates(
            feat.template,
            profile.adaptiveTemplate
          );
          const eScore = FeatureExtractor.compareEdgeHistograms(
            feat.edgeHistogram,
            profile.adaptiveEdgeHistogram
          );
          const score = viewColor * 0.4 + tScore * 0.35 + eScore * 0.25;
          if (score > bestSampleScore) {
            bestSampleScore = score;
            bestViewId = entry.viewId;
            bestTemplate = tScore;
            bestEdge = eScore;
            bestHasKpFloor = true;
            bestHasEmbFloor = !hasEmb || embScore >= 0.52;
          }
        } else {
          for (let idx = 0; idx < entry.samples.length; idx++) {
            const ref = entry.samples[idx]!;
            const templateScore = FeatureExtractor.compareTemplates(
              feat.template,
              ref.features.template
            );
            const edgeScore = FeatureExtractor.compareEdgeHistograms(
              feat.edgeHistogram,
              ref.features.edgeHistogram
            );
            const kpScore = FeatureExtractor.compareKeypoints(
              feat.keypoints,
              ref.features.keypoints
            );

            const score = hasEmb
              ? viewColor * 0.28 +
                templateScore * 0.3 +
                edgeScore * 0.18 +
                kpScore * 0.1 +
                embScore * 0.14
              : viewColor * 0.32 +
                templateScore * 0.34 +
                edgeScore * 0.2 +
                kpScore * 0.14;

            if (score > bestSampleScore) {
              bestSampleScore = score;
              bestSampleIdx = idx;
              bestViewId = entry.viewId;
              bestTemplate = templateScore;
              bestEdge = edgeScore;
              bestKp = kpScore;
              bestHasKpFloor =
                ref.features.keypoints.length < 4 || kpScore >= 0.12;
              bestHasEmbFloor = !hasEmb || embScore >= 0.52;
            }
          }
        }
      }

      const passesTemplateFloor = bestTemplate >= 0.54;
      const passesEdgeFloor = bestEdge >= 0.45;

      if (
        !passesTemplateFloor ||
        !passesEdgeFloor ||
        !bestHasKpFloor ||
        !bestHasEmbFloor
      ) {
        rejectedDistractors++;
        continue;
      }

      const quality = Math.max(
        0,
        Math.min(1, bestTemplate * 0.55 + bestEdge * 0.3 + bestKp * 0.15)
      );

      if (!bestCandidate || bestSampleScore > bestCandidate.confidence) {
        bestCandidate = {
          bbox: prop.bbox,
          confidence: Number(bestSampleScore.toFixed(3)),
          quality: Number(quality.toFixed(3)),
          matchedSampleIndex: bestSampleIdx,
          matchedViewId: bestViewId,
        };
      }
    }

    const minReIdConfidence = 0.68 - config.trackingSensitivity * 0.1; // [0.58..0.67]
    const searchTimeMs = Number((performance.now() - t0).toFixed(2));

    if (!bestCandidate || bestCandidate.confidence < minReIdConfidence) {
      this.pendingCandidate = null;
      this.consecutiveHits = 0;
      return {
        found: false,
        reLocked: false,
        candidate: null,
        searchTimeMs,
        rejectedDistractors,
        proposalCount: topProposals.length,
        bestRawConfidence: bestCandidate?.confidence ?? 0,
      };
    }

    if (this.pendingCandidate) {
      const dist = Math.hypot(
        bestCandidate.bbox.x - this.pendingCandidate.bbox.x,
        bestCandidate.bbox.y - this.pendingCandidate.bbox.y
      );
      if (dist < 0.18) {
        this.consecutiveHits += 1;
      } else {
        this.consecutiveHits = 1;
      }
    } else {
      this.consecutiveHits = 1;
    }

    this.pendingCandidate = bestCandidate;
    const reLocked = this.consecutiveHits >= 2;

    // Sync active view to matched view when re-locking (objectId remains unchanged)
    if (reLocked && bestCandidate.matchedViewId) {
      const matchedView = profile.views.find(
        (v) => v.viewId === bestCandidate.matchedViewId
      );
      if (matchedView && profile.activeViewId !== matchedView.viewId) {
        syncActiveViewToProfile(profile, matchedView);
        profile.viewTransitions += 1;
      }
    }

    return {
      found: true,
      reLocked,
      candidate: bestCandidate,
      searchTimeMs,
      rejectedDistractors,
      proposalCount: topProposals.length,
      bestRawConfidence: bestCandidate.confidence,
    };
  }
}
