import type { TrackingConfig } from "../core/TrackingConfig.ts";
import type { NormalizedBoundingBox } from "../core/TrackingState.ts";
import { EmbeddingExtractor } from "../recognition/EmbeddingExtractor.ts";
import {
  getActiveView,
  syncActiveViewToProfile,
  type ObjectProfile,
} from "../reidentification/ObjectProfile.ts";
import { FeatureTracker } from "./FeatureTracker.ts";
import { OpticalFlowTracker } from "./OpticalFlowTracker.ts";
import { TemplateTracker } from "./TemplateTracker.ts";
import { TrackerSelector } from "./TrackerSelector.ts";

export interface LocalTrackResult {
  success: boolean;
  bbox: NormalizedBoundingBox;
  /** Identity confidence in [0, 1] */
  confidence: number;
  /** Geometric/flow/alignment stability in [0, 1] */
  trackingQuality: number;
  /** Estimated in-plane rotation delta in degrees */
  angleDeltaDeg: number;
  trackingMethod: string;
  activeViewId: string | null;
  activeViewLabel: string | null;
}

export class HybridTracker {
  private opticalFlow = new OpticalFlowTracker();
  private templateTracker = new TemplateTracker();
  private featureTracker = new FeatureTracker();
  private frameCounter = 0;

  public reset(): void {
    this.opticalFlow.reset();
    this.frameCounter = 0;
  }

  public seedFrame(imageData: ImageData): void {
    this.opticalFlow.updateFrame(imageData);
  }

  public track(
    imageData: ImageData,
    prevBbox: NormalizedBoundingBox,
    profile: ObjectProfile,
    config: TrackingConfig,
    embeddingExtractor: EmbeddingExtractor
  ): LocalTrackResult {
    this.frameCounter++;
    const strategy = TrackerSelector.select(config.comparisonMode);

    // 1. Predict candidate box using pyramidal optical flow
    let predictedBbox: NormalizedBoundingBox = { ...prevBbox };
    let flowQuality = 0.55;
    let angleDeltaDeg = 0;

    if (strategy.useOpticalFlow) {
      const flow = this.opticalFlow.track(imageData, prevBbox);
      if (flow.valid) {
        const newW = Math.max(0.05, Math.min(0.85, prevBbox.width * flow.scaleFactor));
        const newH = Math.max(0.05, Math.min(0.85, prevBbox.height * flow.scaleFactor));
        const cx = prevBbox.x + prevBbox.width / 2 + flow.dx;
        const cy = prevBbox.y + prevBbox.height / 2 + flow.dy;
        predictedBbox = {
          x: Math.max(0, Math.min(1 - newW, cx - newW / 2)),
          y: Math.max(0, Math.min(1 - newH, cy - newH / 2)),
          width: newW,
          height: newH,
        };
        flowQuality = Math.min(1, 0.45 + flow.inlierRatio * 0.55);
        angleDeltaDeg = flow.angleDeltaDeg;
      } else {
        flowQuality = Math.max(0.2, flow.inlierRatio * 0.5);
      }
    }

    // 2. Refine position & scale with local NCC template search
    const activeView = getActiveView(profile);
    const refTemplate =
      activeView?.adaptiveTemplate ??
      profile.adaptiveTemplate ??
      profile.referenceSamples[0]?.features.template;

    let refinedBbox = predictedBbox;
    let templateRefineScore = 0.5;
    if (refTemplate) {
      const tm = this.templateTracker.matchLocal(
        imageData,
        predictedBbox,
        refTemplate,
        strategy.searchRadiusNorm,
        strategy.useMultiScaleTemplate
      );
      refinedBbox = tm.bbox;
      templateRefineScore = tm.score;
    }

    // 3. Evaluate all views in profile to detect front<->back transitions without losing objectId
    const w = strategy.weights;
    let bestView = activeView;
    let bestScores = this.featureTracker.evaluateRegion(
      imageData,
      refinedBbox,
      profile,
      strategy.useKeypoints
    );
    let bestRawConfidence = 0;
    let activeViewRawConfidence = 0;

    if (profile.views.length > 0) {
      for (const view of profile.views) {
        const s = this.featureTracker.evaluateView(
          imageData,
          refinedBbox,
          view,
          profile.sharedGeometry.aspectRatio,
          strategy.useKeypoints
        );
        const activeWeightSum =
          w.color +
          w.template +
          w.edge +
          (strategy.useKeypoints ? w.keypoint : 0);

        const viewScore =
          (s.colorScore * w.color +
            Math.max(s.templateScore, view.viewId === activeView?.viewId ? templateRefineScore : 0) *
              w.template +
            s.edgeScore * w.edge +
            (strategy.useKeypoints ? s.keypointScore * w.keypoint : 0)) /
          Math.max(0.01, activeWeightSum);

        if (view.viewId === activeView?.viewId) {
          activeViewRawConfidence = viewScore;
        }
        if (viewScore > bestRawConfidence) {
          bestRawConfidence = viewScore;
          bestView = view;
          bestScores = s;
        }
      }

      // Hysteresis: switch activeViewId only if the alternate view clearly beats the current view
      if (
        bestView &&
        activeView &&
        bestView.viewId !== activeView.viewId &&
        bestRawConfidence > activeViewRawConfidence + 0.06 &&
        bestScores.colorScore >= 0.45
      ) {
        syncActiveViewToProfile(profile, bestView);
        profile.viewTransitions += 1;
      }
    } else {
      const activeWeightSum =
        w.color +
        w.template +
        w.edge +
        (strategy.useKeypoints ? w.keypoint : 0);
      bestRawConfidence =
        (bestScores.colorScore * w.color +
          Math.max(bestScores.templateScore, templateRefineScore) * w.template +
          bestScores.edgeScore * w.edge +
          (strategy.useKeypoints ? bestScores.keypointScore * w.keypoint : 0)) /
        Math.max(0.01, activeWeightSum);
    }

    // Non-blocking async embedding verification in appearance mode
    let embeddingScore = 0;
    let hasEmbedding = false;
    const currentView = getActiveView(profile);
    const refEmb = currentView?.embedding ?? profile.referenceEmbedding;

    if (strategy.useEmbeddingVerification && refEmb) {
      const latestEmb = embeddingExtractor.consumeLatestResult(
        profile.objectId,
        Math.max(0, this.frameCounter - 4)
      );
      if (latestEmb) {
        embeddingScore = EmbeddingExtractor.cosineSimilarity(latestEmb, refEmb);
        hasEmbedding = true;
      }

      if (this.frameCounter % 3 === 0 && !embeddingExtractor.isBusy()) {
        const roi = {
          x: Math.floor(refinedBbox.x * imageData.width),
          y: Math.floor(refinedBbox.y * imageData.height),
          w: Math.max(8, Math.floor(refinedBbox.width * imageData.width)),
          h: Math.max(8, Math.floor(refinedBbox.height * imageData.height)),
        };
        embeddingExtractor.requestEmbeddingAsync(
          imageData,
          roi,
          profile.objectId,
          this.frameCounter
        );
      }
    }

    const finalConfidence = hasEmbedding
      ? bestRawConfidence * (1 - w.embedding) + embeddingScore * w.embedding
      : bestRawConfidence;

    const trackingQuality = Math.max(
      0,
      Math.min(
        1,
        flowQuality * 0.45 + templateRefineScore * 0.35 + bestScores.aspectScore * 0.2
      )
    );

    const minConfidence = 0.62 - config.trackingSensitivity * 0.22; // [0.40..0.60]
    const success =
      finalConfidence >= minConfidence &&
      bestScores.colorScore >= 0.38 &&
      trackingQuality >= 0.3;

    return {
      success,
      bbox: refinedBbox,
      confidence: Number(Math.max(0, Math.min(1, finalConfidence)).toFixed(3)),
      trackingQuality: Number(trackingQuality.toFixed(3)),
      angleDeltaDeg,
      trackingMethod: strategy.methodLabel,
      activeViewId: currentView?.viewId ?? null,
      activeViewLabel: currentView?.label ?? null,
    };
  }
}
