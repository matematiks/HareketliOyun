import type { ColorProfile, NormalizedBoundingBox } from "../core/TrackingState.ts";
import type {
  AppearanceFeatures,
  KeypointDescriptor,
} from "../recognition/FeatureExtractor.ts";

export interface ProfileSample {
  histogram: Float32Array;
  dominantColor: ColorProfile;
  features: AppearanceFeatures;
  embedding: Float32Array | null;
  aspectRatio: number;
  qualityScore: number;
}

export interface ObjectViewProfile {
  viewId: string;
  label: string;
  colorProfile: ColorProfile;
  referenceHistogram: Float32Array;
  adaptiveHistogram: Float32Array;
  template: Float32Array;
  adaptiveTemplate: Float32Array;
  edgeDescriptor: Float32Array;
  adaptiveEdgeHistogram: Float32Array;
  keypoints: KeypointDescriptor[];
  embedding: Float32Array | null;
  adaptiveEmbedding: Float32Array | null;
  referenceSamples: ProfileSample[];
}

export interface SharedGeometry {
  aspectRatio: number;
  areaNorm: number;
  edgeDescriptor: Float32Array;
}

export interface ObjectProfile {
  objectId: string;
  label: string;
  createdAt: number;
  /** Initial bounding box at lock time (normalized mirrored coords) */
  initialBbox: NormalizedBoundingBox;
  /** Multi-view profiles belonging to this single physical object */
  views: ObjectViewProfile[];
  /** Currently active view ID (never alters objectId when switched) */
  activeViewId: string | null;
  /** Shared physical geometry across views */
  sharedGeometry: SharedGeometry;
  /** Number of verified transitions between views */
  viewTransitions: number;

  // Backward-compatible primary/active view fields
  referenceSamples: ProfileSample[];
  referenceHistogram: Float32Array;
  referenceEmbedding: Float32Array | null;
  adaptiveHistogram: Float32Array;
  adaptiveTemplate: Float32Array;
  adaptiveEdgeHistogram: Float32Array;
  adaptiveEmbedding: Float32Array | null;
  dominantColor: ColorProfile;
  aspectRatio: number;
  enrollmentConfidence: number;
  onlineUpdateCount: number;
}

export function getActiveView(profile: ObjectProfile): ObjectViewProfile | null {
  if (profile.views.length === 0) return null;
  if (profile.activeViewId) {
    const found = profile.views.find((v) => v.viewId === profile.activeViewId);
    if (found) return found;
  }
  return profile.views[0] ?? null;
}

export function syncActiveViewToProfile(
  profile: ObjectProfile,
  view: ObjectViewProfile
): void {
  profile.activeViewId = view.viewId;
  profile.dominantColor = { ...view.colorProfile };
  profile.referenceHistogram = view.referenceHistogram;
  profile.adaptiveHistogram = view.adaptiveHistogram;
  profile.adaptiveTemplate = view.adaptiveTemplate;
  profile.adaptiveEdgeHistogram = view.adaptiveEdgeHistogram;
  profile.referenceEmbedding = view.embedding;
  profile.adaptiveEmbedding = view.adaptiveEmbedding;
  profile.referenceSamples = view.referenceSamples;
}
