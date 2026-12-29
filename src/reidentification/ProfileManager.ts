import type { TrackingConfig } from "../core/TrackingConfig.ts";
import type { NormalizedBoundingBox, TrackingStatus } from "../core/TrackingState.ts";
import { ColorAnalyzer } from "../recognition/ColorAnalyzer.ts";
import { EmbeddingExtractor } from "../recognition/EmbeddingExtractor.ts";
import { FeatureExtractor } from "../recognition/FeatureExtractor.ts";
import type { ObjectProfile } from "./ObjectProfile.ts";

export interface ProfileUpdateDecision {
  allowed: boolean;
  reason: string | null;
}

export class ProfileManager {
  private lastUpdateAt = 0;

  public canUpdateProfile(
    status: TrackingStatus,
    confidence: number,
    trackingQuality: number,
    config: TrackingConfig
  ): ProfileUpdateDecision {
    if (status !== "tracking") {
      return {
        allowed: false,
        reason: `Blocked: status is '${status}' (only allowed during 'tracking')`,
      };
    }
    if (confidence < config.profileUpdateMinConfidence) {
      return {
        allowed: false,
        reason: `Blocked: confidence ${confidence.toFixed(2)} < ${config.profileUpdateMinConfidence.toFixed(2)}`,
      };
    }
    if (trackingQuality < config.profileUpdateMinQuality) {
      return {
        allowed: false,
        reason: `Blocked: quality ${trackingQuality.toFixed(2)} < ${config.profileUpdateMinQuality.toFixed(2)}`,
      };
    }
    return { allowed: true, reason: null };
  }

  /**
   * Conservatively updates adaptive appearance fields while preserving frozen enrollment references.
   */
  public maybeUpdateProfile(
    profile: ObjectProfile,
    imageData: ImageData,
    bbox: NormalizedBoundingBox,
    status: TrackingStatus,
    confidence: number,
    trackingQuality: number,
    timestamp: number,
    config: TrackingConfig,
    embeddingExtractor: EmbeddingExtractor
  ): ProfileUpdateDecision {
    const decision = this.canUpdateProfile(
      status,
      confidence,
      trackingQuality,
      config
    );
    if (!decision.allowed) {
      return decision;
    }

    // Rate limit online updates to at most once every 350ms
    if (timestamp - this.lastUpdateAt < 350) {
      return { allowed: true, reason: null };
    }
    this.lastUpdateAt = timestamp;

    const roi = {
      x: Math.max(0, Math.floor(bbox.x * imageData.width)),
      y: Math.max(0, Math.floor(bbox.y * imageData.height)),
      w: Math.max(6, Math.floor(bbox.width * imageData.width)),
      h: Math.max(6, Math.floor(bbox.height * imageData.height)),
    };

    const { histogram } = ColorAnalyzer.extractProfile(
      imageData.data,
      imageData.width,
      imageData.height,
      roi
    );
    const feat = FeatureExtractor.extract(
      imageData.data,
      imageData.width,
      imageData.height,
      roi
    );

    const alpha = 0.05; // conservative EMA
    for (let i = 0; i < profile.adaptiveHistogram.length; i++) {
      profile.adaptiveHistogram[i] =
        (profile.adaptiveHistogram[i] ?? 0) * (1 - alpha) +
        (histogram[i] ?? 0) * alpha;
    }
    for (let i = 0; i < profile.adaptiveTemplate.length; i++) {
      profile.adaptiveTemplate[i] =
        (profile.adaptiveTemplate[i] ?? 0) * (1 - alpha) +
        (feat.template[i] ?? 0) * alpha;
    }
    for (let i = 0; i < profile.adaptiveEdgeHistogram.length; i++) {
      profile.adaptiveEdgeHistogram[i] =
        (profile.adaptiveEdgeHistogram[i] ?? 0) * (1 - alpha) +
        (feat.edgeHistogram[i] ?? 0) * alpha;
    }

    if (config.enableEmbeddingModel && profile.adaptiveEmbedding) {
      const emb = embeddingExtractor.extractEmbedding(imageData, roi);
      if (emb && emb.length === profile.adaptiveEmbedding.length) {
        for (let i = 0; i < emb.length; i++) {
          profile.adaptiveEmbedding[i] =
            (profile.adaptiveEmbedding[i] ?? 0) * (1 - alpha) +
            (emb[i] ?? 0) * alpha;
        }
      }
    }

    profile.onlineUpdateCount += 1;
    return { allowed: true, reason: null };
  }
}
