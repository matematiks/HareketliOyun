import type { TrackingConfig } from "../core/TrackingConfig.ts";
import type { TrackingLifecycle } from "../core/TrackingLifecycle.ts";
import type {
  EnrollmentFeedback,
  NormalizedBoundingBox,
} from "../core/TrackingState.ts";
import type {
  ObjectProfile,
  ObjectViewProfile,
  ProfileSample,
} from "../reidentification/ObjectProfile.ts";
import { CandidateDetector } from "./CandidateDetector.ts";
import { ColorAnalyzer } from "./ColorAnalyzer.ts";
import { EmbeddingExtractor } from "./EmbeddingExtractor.ts";
import { FeatureExtractor } from "./FeatureExtractor.ts";

export interface EnrollmentStepResult {
  feedback: EnrollmentFeedback;
  lockedProfile: ObjectProfile | null;
}

const MAX_CONTINUITY_GAP_MS = 1800;

export class EnrollmentManager {
  private candidateDetector = new CandidateDetector();
  private samples: ProfileSample[] = [];
  private sampleStartTime = 0;
  private lastSampleTime = 0;
  private lastCandidateBbox: NormalizedBoundingBox | null = null;
  private objectCounter = 0;
  private retryGuidance: string | null = null;

  // Multi-view stage state
  private firstView: ObjectViewProfile | null = null;
  private firstViewConfidence = 0;
  private firstViewBbox: NormalizedBoundingBox | null = null;
  private lastSeenInZoneAt = 0;

  public reset(lifecycle: TrackingLifecycle): void {
    this.candidateDetector.resetBackground();
    this.samples = [];
    this.sampleStartTime = 0;
    this.lastSampleTime = 0;
    this.lastCandidateBbox = null;
    this.retryGuidance = null;
    this.firstView = null;
    this.firstViewConfidence = 0;
    this.firstViewBbox = null;
    this.lastSeenInZoneAt = 0;
    lifecycle.transitionEnrollment("WAITING_FOR_OBJECT");
  }

  public processFrame(
    imageData: ImageData,
    timestamp: number,
    config: TrackingConfig,
    lifecycle: TrackingLifecycle,
    embeddingExtractor: EmbeddingExtractor
  ): EnrollmentStepResult {
    const phase = lifecycle.getEnrollmentPhase();

    if (phase === "IDLE") {
      lifecycle.transitionEnrollment("CAMERA_READY");
      lifecycle.transitionEnrollment("WAITING_FOR_OBJECT");
    } else if (phase === "CAMERA_READY") {
      lifecycle.transitionEnrollment("WAITING_FOR_OBJECT");
    }

    const candidate = this.candidateDetector.detect(
      imageData,
      config.enrollmentZone,
      config.detectionSensitivity
    );

    if (!candidate.detected || !candidate.pixelRoi || !candidate.bbox) {
      // Check continuity if waiting for second view
      if (lifecycle.getEnrollmentPhase() === "WAITING_FOR_SECOND_VIEW") {
        if (timestamp - this.lastSeenInZoneAt > MAX_CONTINUITY_GAP_MS) {
          this.reset(lifecycle);
          this.retryGuidance =
            "Continuity lost between sides. Keep the same object in the zone while turning it.";
          return {
            feedback: {
              phase: lifecycle.getEnrollmentPhase(),
              targetZone: config.enrollmentZone,
              candidateDetected: false,
              candidateBbox: null,
              progress: 0,
              sampleCount: 0,
              targetSamples: this.targetSamplesCount(config.samplingDurationMs),
              imageQuality: candidate.qualityScore,
              confidence: 0,
              message: "Bring the object into the target area.",
              retryGuidance: this.retryGuidance,
            },
            lockedProfile: null,
          };
        }

        return {
          feedback: {
            phase: "WAITING_FOR_SECOND_VIEW",
            targetZone: config.enrollmentZone,
            candidateDetected: false,
            candidateBbox: null,
            progress: 0.5,
            sampleCount: 0,
            targetSamples: this.targetSamplesCount(config.samplingDurationMs),
            imageQuality: candidate.qualityScore,
            confidence: this.firstViewConfidence,
            message: "View 1 saved! Turn the object to show its other side.",
            retryGuidance: null,
          },
          lockedProfile: null,
        };
      }

      if (
        lifecycle.getEnrollmentPhase() === "SAMPLE_COLLECTION" &&
        timestamp - this.lastSampleTime > 650
      ) {
        this.samples = [];
        this.sampleStartTime = 0;
        this.retryGuidance =
          candidate.rejectionReason ??
          "Object left the target zone. Hold it steady to retry.";
        lifecycle.transitionEnrollment(
          this.firstView ? "WAITING_FOR_SECOND_VIEW" : "WAITING_FOR_OBJECT"
        );
      } else if (lifecycle.getEnrollmentPhase() === "OBJECT_CANDIDATE") {
        lifecycle.transitionEnrollment("WAITING_FOR_OBJECT");
      }

      return {
        feedback: {
          phase: lifecycle.getEnrollmentPhase(),
          targetZone: config.enrollmentZone,
          candidateDetected: false,
          candidateBbox: null,
          progress: this.computeProgress(timestamp, config.samplingDurationMs),
          sampleCount: this.samples.length,
          targetSamples: this.targetSamplesCount(config.samplingDurationMs),
          imageQuality: candidate.qualityScore,
          confidence: 0,
          message: candidate.rejectionReason ?? "Bring the object into the target area.",
          retryGuidance: this.retryGuidance,
        },
        lockedProfile: null,
      };
    }

    this.retryGuidance = null;
    this.lastCandidateBbox = candidate.bbox;
    this.lastSeenInZoneAt = timestamp;

    // If waiting for second view, check that the user actually turned to a distinct side
    if (lifecycle.getEnrollmentPhase() === "WAITING_FOR_SECOND_VIEW" && this.firstView) {
      const { histogram } = ColorAnalyzer.extractProfile(
        imageData.data,
        imageData.width,
        imageData.height,
        candidate.pixelRoi,
        candidate.mask
      );
      const simToFirst = ColorAnalyzer.compareHistograms(
        histogram,
        this.firstView.referenceHistogram
      );

      if (simToFirst > 0.78) {
        return {
          feedback: {
            phase: "WAITING_FOR_SECOND_VIEW",
            targetZone: config.enrollmentZone,
            candidateDetected: true,
            candidateBbox: candidate.bbox,
            progress: 0.5,
            sampleCount: 0,
            targetSamples: this.targetSamplesCount(config.samplingDurationMs),
            imageQuality: candidate.qualityScore,
            confidence: this.firstViewConfidence,
            message: "View 1 saved! Turn the object to show its other side.",
            retryGuidance: null,
          },
          lockedProfile: null,
        };
      }

      // Distinct second side detected with spatial continuity -> start sampling View 2
      lifecycle.transitionEnrollment("SAMPLE_COLLECTION");
      this.sampleStartTime = timestamp;
      this.samples = [];
    }

    if (lifecycle.getEnrollmentPhase() === "WAITING_FOR_OBJECT") {
      lifecycle.transitionEnrollment("OBJECT_CANDIDATE");
    }

    const minQuality = Math.max(0.32, 0.58 - config.detectionSensitivity * 0.25);

    if (candidate.qualityScore < minQuality) {
      return {
        feedback: {
          phase: lifecycle.getEnrollmentPhase(),
          targetZone: config.enrollmentZone,
          candidateDetected: true,
          candidateBbox: candidate.bbox,
          progress: this.computeProgress(timestamp, config.samplingDurationMs),
          sampleCount: this.samples.length,
          targetSamples: this.targetSamplesCount(config.samplingDurationMs),
          imageQuality: candidate.qualityScore,
          confidence: candidate.qualityScore * 0.7,
          message:
            candidate.rejectionReason ??
            "Hold the object steady for clearer image.",
          retryGuidance: null,
        },
        lockedProfile: null,
      };
    }

    if (lifecycle.getEnrollmentPhase() === "OBJECT_CANDIDATE") {
      lifecycle.transitionEnrollment("SAMPLE_COLLECTION");
      this.sampleStartTime = timestamp;
      this.samples = [];
    }

    if (timestamp - this.lastSampleTime >= 90 || this.samples.length === 0) {
      const { histogram, dominant } = ColorAnalyzer.extractProfile(
        imageData.data,
        imageData.width,
        imageData.height,
        candidate.pixelRoi,
        candidate.mask
      );
      const features = FeatureExtractor.extract(
        imageData.data,
        imageData.width,
        imageData.height,
        candidate.pixelRoi
      );
      const embedding = config.enableEmbeddingModel
        ? embeddingExtractor.extractEmbedding(imageData, candidate.pixelRoi)
        : null;

      this.samples.push({
        histogram,
        dominantColor: dominant,
        features,
        embedding,
        aspectRatio: features.aspectRatio,
        qualityScore: candidate.qualityScore,
      });
      this.lastSampleTime = timestamp;
    }

    const elapsed = timestamp - this.sampleStartTime;
    const targetSamples = this.targetSamplesCount(config.samplingDurationMs);
    const stageProgress = Math.min(1, elapsed / config.samplingDurationMs);
    const overallProgress = config.multiViewEnrollment
      ? this.firstView
        ? 0.5 + stageProgress * 0.5
        : stageProgress * 0.5
      : stageProgress;

    if (elapsed >= config.samplingDurationMs && this.samples.length >= 6) {
      const viewLabel = this.firstView ? "view-2" : "view-1";
      const builtView = this.validateAndBuildView(viewLabel);

      if (!builtView.view) {
        this.samples = [];
        this.sampleStartTime = 0;
        this.retryGuidance =
          builtView.reason ??
          "Samples were inconsistent. Please hold one side steady.";
        lifecycle.transitionEnrollment(
          this.firstView ? "WAITING_FOR_SECOND_VIEW" : "WAITING_FOR_OBJECT"
        );
        return {
          feedback: {
            phase: lifecycle.getEnrollmentPhase(),
            targetZone: config.enrollmentZone,
            candidateDetected: true,
            candidateBbox: this.lastCandidateBbox,
            progress: this.firstView ? 0.5 : 0,
            sampleCount: 0,
            targetSamples,
            imageQuality: candidate.qualityScore,
            confidence: builtView.confidence,
            message: this.retryGuidance,
            retryGuidance: this.retryGuidance,
          },
          lockedProfile: null,
        };
      }

      // If multi-view is enabled and we just finished View 1, prompt for View 2
      if (config.multiViewEnrollment && !this.firstView) {
        this.firstView = builtView.view;
        this.firstViewConfidence = builtView.confidence;
        this.firstViewBbox = { ...this.lastCandidateBbox };
        this.samples = [];
        this.sampleStartTime = 0;
        this.lastSeenInZoneAt = timestamp;
        lifecycle.transitionEnrollment("WAITING_FOR_SECOND_VIEW");

        return {
          feedback: {
            phase: "WAITING_FOR_SECOND_VIEW",
            targetZone: config.enrollmentZone,
            candidateDetected: true,
            candidateBbox: this.lastCandidateBbox,
            progress: 0.5,
            sampleCount: 0,
            targetSamples,
            imageQuality: candidate.qualityScore,
            confidence: builtView.confidence,
            message: "View 1 saved! Turn the object to show its other side.",
            retryGuidance: null,
          },
          lockedProfile: null,
        };
      }

      // Otherwise finalize and lock ObjectProfile (1 or 2 views under one objectId)
      lifecycle.transitionEnrollment("PROFILE_VALIDATION");
      const views = this.firstView
        ? [this.firstView, builtView.view]
        : [builtView.view];
      const avgConf = this.firstView
        ? (this.firstViewConfidence + builtView.confidence) / 2
        : builtView.confidence;

      const profile = this.buildIdentityProfile(
        views,
        avgConf,
        config,
        timestamp
      );

      lifecycle.transitionEnrollment("OBJECT_LOCKED");
      lifecycle.transitionEnrollment("TRACKING");

      return {
        feedback: {
          phase: "TRACKING",
          targetZone: config.enrollmentZone,
          candidateDetected: true,
          candidateBbox: this.lastCandidateBbox,
          progress: 1,
          sampleCount: this.samples.length,
          targetSamples,
          imageQuality: candidate.qualityScore,
          confidence: avgConf,
          message:
            views.length > 1
              ? "Multi-view object enrolled! Both sides share one identity."
              : "Object enrolled! You can move it anywhere now.",
          retryGuidance: null,
        },
        lockedProfile: profile,
      };
    }

    return {
      feedback: {
        phase: lifecycle.getEnrollmentPhase(),
        targetZone: config.enrollmentZone,
        candidateDetected: true,
        candidateBbox: candidate.bbox,
        progress: overallProgress,
        sampleCount: this.samples.length,
        targetSamples,
        imageQuality: candidate.qualityScore,
        confidence: Math.min(0.95, 0.4 + stageProgress * 0.5),
        message: this.firstView
          ? "Collecting View 2 samples... hold steady."
          : "Collecting object samples... hold steady.",
        retryGuidance: this.retryGuidance,
      },
      lockedProfile: null,
    };
  }

  private targetSamplesCount(samplingDurationMs: number): number {
    return Math.max(6, Math.round(samplingDurationMs / 100));
  }

  private computeProgress(timestamp: number, samplingDurationMs: number): number {
    if (this.sampleStartTime === 0 || this.samples.length === 0) return 0;
    return Math.min(
      1,
      Math.max(0, (timestamp - this.sampleStartTime) / samplingDurationMs)
    );
  }

  private validateAndBuildView(viewId: string): {
    view: ObjectViewProfile | null;
    confidence: number;
    reason?: string;
  } {
    if (this.samples.length < 5 || !this.lastCandidateBbox) {
      return {
        view: null,
        confidence: 0,
        reason: "Not enough valid samples collected.",
      };
    }

    const sorted = [...this.samples].sort(
      (a, b) => b.qualityScore - a.qualityScore
    );
    const anchor = sorted[0]!;
    let colorConsistencySum = 0;
    let templateConsistencySum = 0;

    for (const s of this.samples) {
      colorConsistencySum += ColorAnalyzer.compareHistograms(
        anchor.histogram,
        s.histogram
      );
      templateConsistencySum += FeatureExtractor.compareTemplates(
        anchor.features.template,
        s.features.template
      );
    }

    const avgColorConsistency = colorConsistencySum / this.samples.length;
    const avgTemplateConsistency = templateConsistencySum / this.samples.length;
    const overallConfidence =
      avgColorConsistency * 0.55 + avgTemplateConsistency * 0.45;

    if (avgColorConsistency < 0.62 || overallConfidence < 0.58) {
      return {
        view: null,
        confidence: overallConfidence,
        reason:
          "Object appearance changed too much during sampling. Hold one side steady.",
      };
    }

    const histLen = anchor.histogram.length;
    const avgHist = new Float32Array(histLen);
    for (const s of this.samples) {
      for (let i = 0; i < histLen; i++) {
        avgHist[i] =
          (avgHist[i] ?? 0) + (s.histogram[i] ?? 0) / this.samples.length;
      }
    }

    const embSamples = this.samples
      .map((s) => s.embedding)
      .filter((e): e is Float32Array => e !== null);
    let avgEmbedding: Float32Array | null = null;
    if (embSamples.length > 0) {
      const embLen = embSamples[0]!.length;
      avgEmbedding = new Float32Array(embLen);
      for (const e of embSamples) {
        for (let i = 0; i < embLen; i++) {
          avgEmbedding[i] =
            (avgEmbedding[i] ?? 0) + (e[i] ?? 0) / embSamples.length;
        }
      }
    }

    const stride = Math.max(1, Math.floor(this.samples.length / 6));
    const diverseRefs: ProfileSample[] = [];
    for (
      let i = 0;
      i < this.samples.length && diverseRefs.length < 6;
      i += stride
    ) {
      const s = this.samples[i];
      if (s && s.qualityScore >= 0.35) {
        diverseRefs.push(s);
      }
    }
    const referenceSamples =
      diverseRefs.length >= 2 ? diverseRefs : sorted.slice(0, 4);

    const view: ObjectViewProfile = {
      viewId,
      label: viewId,
      colorProfile: { ...anchor.dominantColor },
      referenceHistogram: new Float32Array(avgHist),
      adaptiveHistogram: new Float32Array(avgHist),
      template: new Float32Array(anchor.features.template),
      adaptiveTemplate: new Float32Array(anchor.features.template),
      edgeDescriptor: new Float32Array(anchor.features.edgeHistogram),
      adaptiveEdgeHistogram: new Float32Array(anchor.features.edgeHistogram),
      keypoints: anchor.features.keypoints,
      embedding: avgEmbedding ? new Float32Array(avgEmbedding) : null,
      adaptiveEmbedding: avgEmbedding ? new Float32Array(avgEmbedding) : null,
      referenceSamples,
    };

    return { view, confidence: overallConfidence };
  }

  private buildIdentityProfile(
    views: ObjectViewProfile[],
    confidence: number,
    config: TrackingConfig,
    timestamp: number
  ): ObjectProfile {
    this.objectCounter += 1;
    const objectId = `obj_${this.objectCounter}_${Math.floor(timestamp)}`;
    const primary = views[views.length - 1] ?? views[0]!;
    const initBbox = this.firstViewBbox ?? this.lastCandidateBbox!;

    const sharedEdge = new Float32Array(primary.edgeDescriptor.length);
    for (const v of views) {
      for (let i = 0; i < sharedEdge.length; i++) {
        sharedEdge[i] =
          (sharedEdge[i] ?? 0) + (v.edgeDescriptor[i] ?? 0) / views.length;
      }
    }

    const avgAspect =
      views.reduce(
        (acc, v) => acc + (v.referenceSamples[0]?.aspectRatio ?? 1),
        0
      ) / views.length;

    return {
      objectId,
      label: config.objectLabel || "Enrolled Object",
      createdAt: timestamp,
      initialBbox: { ...initBbox },
      views,
      activeViewId: primary.viewId,
      sharedGeometry: {
        aspectRatio: Number(avgAspect.toFixed(3)),
        areaNorm: Number((initBbox.width * initBbox.height).toFixed(4)),
        edgeDescriptor: sharedEdge,
      },
      viewTransitions: 0,

      // Backward-compatible active-view fields
      referenceSamples: primary.referenceSamples,
      referenceHistogram: primary.referenceHistogram,
      referenceEmbedding: primary.embedding,
      adaptiveHistogram: primary.adaptiveHistogram,
      adaptiveTemplate: primary.adaptiveTemplate,
      adaptiveEdgeHistogram: primary.adaptiveEdgeHistogram,
      adaptiveEmbedding: primary.adaptiveEmbedding,
      dominantColor: { ...primary.colorProfile },
      aspectRatio: avgAspect,
      enrollmentConfidence: Number(confidence.toFixed(3)),
      onlineUpdateCount: 0,
    };
  }
}
