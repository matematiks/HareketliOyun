import type { MotionFilterProfileName } from "./MotionProfiles.ts";
import { getMotionFilterProfile } from "./MotionProfiles.ts";
import type { PoseLandmarkName, PoseTrackingStatus } from "./PoseTypes.ts";

export const MOTION_API_VERSION = "0.1.0" as const;

export type MotionTrackingStatus = Exclude<PoseTrackingStatus, "idle">;

export interface MotionCoordinateSpace {
  readonly origin: "top-left";
  readonly xRange: readonly [0, 1];
  readonly yRange: readonly [0, 1];
  readonly zSemantics: "hip-relative-depth";
  readonly velocityUnit: "normalized-units-per-second";
  readonly timestampSource: "performance.now-ms";
  readonly mirrored: boolean;
  /** Source frame width/height ratio used to keep detector geometry aspect-independent */
  readonly aspectRatio: number;
}

export interface NormalizedPoint {
  x: number;
  y: number;
  z: number;
  confidence: number;
}

export interface MotionVelocity {
  vx: number;
  vy: number;
  vz: number;
}

export interface JointState {
  /** Fixed BlazePose landmark index (0..32) */
  index: number;
  /** Fixed anatomical landmark name (preserved in mirror mode) */
  name: PoseLandmarkName;
  /** Explicit validity flag; false when missing or below confidence threshold */
  valid: boolean;
  /** Landmark confidence/visibility in [0, 1] */
  confidence: number;
  /** Filtered normalized position; null when valid is false (never zero-filled) */
  position: NormalizedPoint | null;
  /** Velocity in normalized units per second; null when invalid */
  velocity: MotionVelocity | null;
}

export interface ContinuousMotionState {
  apiVersion: typeof MOTION_API_VERSION;
  playerId: string;
  /** Monotonic performance.now() timestamp in milliseconds */
  timestamp: number;
  frameId: number;
  coordinateSpace: MotionCoordinateSpace;
  trackingStatus: MotionTrackingStatus;
  /** Keyed by fixed anatomical landmark name (all 33 entries always present) */
  joints: Record<PoseLandmarkName, JointState>;
  /** Fixed-order array of all 33 joints (indices 0..32) */
  orderedJoints: readonly JointState[];
  /** Hip-centered (or torso-centered) body center; null when torso joints invalid */
  bodyCenter: NormalizedPoint | null;
  /** Estimated normalized torso scale (shoulder-hip distance); null when unavailable */
  bodyScale: number | null;
  /** Count of currently valid joints (0..33) */
  validJointCount: number;
  /** MotionEngine processing duration in milliseconds */
  processingTimeMs: number;
}

export interface FilterConfig {
  minCutoff: number;
  beta: number;
  dCutoff: number;
}

export interface MotionEngineConfig {
  playerId: string;
  profile: MotionFilterProfileName;
  filteringEnabled: boolean;
  minLandmarkConfidence: number;
  xyFilter: FilterConfig;
  limbXyFilter: FilterConfig;
  zFilter: FilterConfig;
  /** Minimum dt (ms) required before computing velocity (prevents near-zero division spikes) */
  minValidDtMs: number;
  /** Maximum dt (ms) before resetting filter & velocity history (prevents stale/low-FPS spikes) */
  maxValidDtMs: number;
  /** Exponential smoothing factor for velocity in (0, 1] */
  velocitySmoothingAlpha: number;
}

export function createDefaultMotionEngineConfig(
  profileName: MotionFilterProfileName = "action"
): MotionEngineConfig {
  const profile = getMotionFilterProfile(profileName);
  return {
    playerId: "player-1",
    profile: profile.name,
    filteringEnabled: profile.filteringEnabled,
    minLandmarkConfidence: 0.35,
    xyFilter: profile.xyFilter,
    limbXyFilter: profile.limbXyFilter,
    zFilter: profile.zFilter,
    minValidDtMs: 1,
    maxValidDtMs: 250,
    velocitySmoothingAlpha: profile.velocitySmoothingAlpha,
  };
}

/**
 * Provider-agnostic pose input consumed by MotionEngine.
 * Intentionally decoupled from MediaPipe or any specific vision SDK.
 */
export interface MotionRawLandmark {
  index: number;
  name: PoseLandmarkName;
  x: number;
  y: number;
  z: number;
  confidence: number;
}

export interface MotionPoseInput {
  timestamp: number;
  frameId: number;
  mirrored: boolean;
  aspectRatio?: number;
  detected: boolean;
  status: PoseTrackingStatus;
  landmarks: readonly MotionRawLandmark[];
}
