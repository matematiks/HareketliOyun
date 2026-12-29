import type { NormalizedBoundingBox } from "./TrackingState.ts";

export type TrackingComparisonMode =
  | "hybrid"
  | "appearance"
  | "fast";

export type EnrollmentZonePreset =
  | "top-right"
  | "top-left"
  | "center"
  | "bottom-right"
  | "bottom-left"
  | "custom";

export type ResolutionPreset = "640x480" | "960x540" | "1280x720";

export interface TrackingConfig {
  /** Algorithmic mode: hybrid (balanced), appearance (shape+embedding+color heavy), fast (optical flow+template) */
  comparisonMode: TrackingComparisonMode;
  /** Detection sensitivity [0.1, 1.0] - higher accepts candidates more readily */
  detectionSensitivity: number;
  /** Tracking sensitivity [0.1, 1.0] - higher tolerates more appearance drift before declaring LOST */
  trackingSensitivity: number;
  /** Target zone preset position */
  enrollmentZonePreset: EnrollmentZonePreset;
  /** Custom or resolved target zone in normalized mirrored coordinates [0, 1] */
  enrollmentZone: NormalizedBoundingBox;
  /** Relative size of target zone [0.18, 0.45] */
  enrollmentZoneSize: number;
  /** Sampling duration in milliseconds (default 1500ms, range 1000-2500ms) */
  samplingDurationMs: number;
  /** Camera resolution preset */
  cameraResolution: ResolutionPreset;
  /** Minimum confidence required to allow online profile update */
  profileUpdateMinConfidence: number;
  /** Minimum tracking quality required to allow online profile update */
  profileUpdateMinQuality: number;
  /** Processing width for vision algorithms (downscaled for speed) */
  processingWidth: number;
  /** Processing height for vision algorithms */
  processingHeight: number;
  /** Optional user-provided label for the enrolled object */
  objectLabel: string;
  /** Enable MediaPipe ImageEmbedder when available */
  enableEmbeddingModel: boolean;
  /** Reliability-first target processing cadence in FPS (0 = unthrottled lightweight tracking) */
  targetProcessingFps: number;
  /** Enable two-stage multi-view enrollment (e.g. front & back sides of a racket under one objectId) */
  multiViewEnrollment: boolean;
}

export function resolveEnrollmentZone(
  preset: EnrollmentZonePreset,
  size: number,
  custom?: NormalizedBoundingBox
): NormalizedBoundingBox {
  const clampedSize = Math.max(0.18, Math.min(0.45, size));
  const width = clampedSize;
  const height = Math.min(0.55, clampedSize * 1.15);
  const margin = 0.05;

  switch (preset) {
    case "top-right":
      return { x: 1 - width - margin, y: margin + 0.03, width, height };
    case "top-left":
      return { x: margin, y: margin + 0.03, width, height };
    case "center":
      return { x: (1 - width) / 2, y: (1 - height) / 2, width, height };
    case "bottom-right":
      return { x: 1 - width - margin, y: 1 - height - margin, width, height };
    case "bottom-left":
      return { x: margin, y: 1 - height - margin, width, height };
    case "custom":
      return custom ?? { x: 1 - width - margin, y: margin + 0.03, width, height };
  }
}

export function createDefaultConfig(): TrackingConfig {
  const size = 0.28;
  return {
    comparisonMode: "hybrid",
    detectionSensitivity: 0.65,
    trackingSensitivity: 0.65,
    enrollmentZonePreset: "top-right",
    enrollmentZone: resolveEnrollmentZone("top-right", size),
    enrollmentZoneSize: size,
    samplingDurationMs: 1500,
    cameraResolution: "640x480",
    profileUpdateMinConfidence: 0.78,
    profileUpdateMinQuality: 0.75,
    processingWidth: 320,
    processingHeight: 240,
    objectLabel: "Enrolled Object",
    enableEmbeddingModel: true,
    targetProcessingFps: 0,
    multiViewEnrollment: false,
  };
}

export function resolutionToDimensions(preset: ResolutionPreset): {
  width: number;
  height: number;
} {
  switch (preset) {
    case "640x480":
      return { width: 640, height: 480 };
    case "960x540":
      return { width: 960, height: 540 };
    case "1280x720":
      return { width: 1280, height: 720 };
  }
}
