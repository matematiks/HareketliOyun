export const TRACKING_API_VERSION = "1.0.0" as const;

export type TrackingStatus =
  | "idle"
  | "searching"
  | "tracking"
  | "lost"
  | "reacquiring";

export type EnrollmentPhase =
  | "IDLE"
  | "CAMERA_READY"
  | "WAITING_FOR_OBJECT"
  | "OBJECT_CANDIDATE"
  | "SAMPLE_COLLECTION"
  | "WAITING_FOR_SECOND_VIEW"
  | "PROFILE_VALIDATION"
  | "OBJECT_LOCKED"
  | "TRACKING";

export interface NormalizedBoundingBox {
  /** Top-left X in normalized mirrored coordinates [0, 1] */
  x: number;
  /** Top-left Y in normalized mirrored coordinates [0, 1] */
  y: number;
  /** Width in normalized coordinates [0, 1] */
  width: number;
  /** Height in normalized coordinates [0, 1] */
  height: number;
}

export interface ColorProfile {
  /** Dominant hue in degrees [0, 360) */
  dominantHue: number;
  /** Dominant saturation [0, 1] */
  dominantSaturation: number;
  /** Dominant value/brightness [0, 1] */
  dominantValue: number;
}

export interface TrackingState {
  detected: boolean;
  status: TrackingStatus;
  label: string | null;
  objectId: string | null;
  x: number;
  y: number;
  bbox: NormalizedBoundingBox | null;
  vx: number;
  vy: number;
  angle: number | null;
  confidence: number;
  trackingQuality: number;
  colorProfile: ColorProfile | null;
  timestamp: number;
  frameId: number;
  trackingMethod: string;
  isReacquired: boolean;
  ageMs: number;
  reIdMs: number | null;
  activeViewId?: string | null;
  activeViewLabel?: string | null;
}

export interface EnrollmentFeedback {
  phase: EnrollmentPhase;
  targetZone: NormalizedBoundingBox;
  candidateDetected: boolean;
  candidateBbox: NormalizedBoundingBox | null;
  progress: number; // 0..1
  sampleCount: number;
  targetSamples: number;
  imageQuality: number; // 0..1
  confidence: number; // 0..1
  message: string;
  retryGuidance: string | null;
}

export interface RuntimeBackendDetails {
  supported: string[];
  initialized: string[];
  activeExecution: string;
}

export interface TelemetrySnapshot {
  apiVersion: string;
  state: TrackingState;
  enrollment: EnrollmentFeedback;
  fps: number;
  processingTimeMs: number;
  p95ProcessingTimeMs: number;
  frameIntervalMs: number;
  p95FrameIntervalMs: number;
  droppedFrames: number;
  endToEndLatencyMs: number;
  activeBackend: string;
  runtimeDetails: RuntimeBackendDetails;
  profileUpdateAllowed: boolean;
  profileUpdateBlockReason: string | null;
  isSimulated: boolean;
  frameResolution: { width: number; height: number };
}

export function createInitialTrackingState(): TrackingState {
  return {
    detected: false,
    status: "idle",
    label: null,
    objectId: null,
    x: 0.5,
    y: 0.5,
    bbox: null,
    vx: 0,
    vy: 0,
    angle: null,
    confidence: 0,
    trackingQuality: 0,
    colorProfile: null,
    timestamp: 0,
    frameId: 0,
    trackingMethod: "none",
    isReacquired: false,
    ageMs: 0,
    reIdMs: null,
    activeViewId: null,
    activeViewLabel: null,
  };
}
