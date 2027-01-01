/**
 * Standard 33 MediaPipe BlazePose landmark names in index order (0..32).
 * Anatomical left/right names are always preserved regardless of mirror mode.
 */
export const POSE_LANDMARK_NAMES = [
  "nose",
  "left_eye_inner",
  "left_eye",
  "left_eye_outer",
  "right_eye_inner",
  "right_eye",
  "right_eye_outer",
  "left_ear",
  "right_ear",
  "mouth_left",
  "mouth_right",
  "left_shoulder",
  "right_shoulder",
  "left_elbow",
  "right_elbow",
  "left_wrist",
  "right_wrist",
  "left_pinky",
  "right_pinky",
  "left_index",
  "right_index",
  "left_thumb",
  "right_thumb",
  "left_hip",
  "right_hip",
  "left_knee",
  "right_knee",
  "left_ankle",
  "right_ankle",
  "left_heel",
  "right_heel",
  "left_foot_index",
  "right_foot_index",
] as const;

export type PoseLandmarkName = (typeof POSE_LANDMARK_NAMES)[number];

export type PoseTrackingStatus =
  | "idle"
  | "initializing"
  | "tracking"
  | "lost"
  | "reacquiring";

export interface PoseLandmark {
  index: number;
  name: PoseLandmarkName;
  /** Normalized X in [0, 1], top-left origin (mirrored if mirrored=true) */
  x: number;
  /** Normalized Y in [0, 1], top-left origin */
  y: number;
  /** Relative depth (hip-center referenced, smaller = closer to camera) */
  z: number;
  /** Landmark visibility/confidence in [0, 1] */
  visibility: number;
  /** Landmark presence score in [0, 1] */
  presence: number;
}

export interface PoseFrame {
  /** Monotonic performance.now() timestamp in ms */
  timestamp: number;
  frameId: number;
  mirrored: boolean;
  /** Video frame width / height aspect ratio (defaults to 4/3 when unavailable) */
  aspectRatio?: number;
  detected: boolean;
  status: PoseTrackingStatus;
  /** Overall pose confidence (mean visibility of core body landmarks) in [0, 1] */
  confidence: number;
  landmarks: PoseLandmark[];
  processingTimeMs: number;
}

export interface PoseTelemetry {
  status: PoseTrackingStatus;
  modelReady: boolean;
  backend: string;
  fps: number;
  processingTimeMs: number;
  p95ProcessingTimeMs: number;
  droppedFrames: number;
  landmarkCount: number;
  averageVisibility: number;
  lostDurationMs: number | null;
  errorMessage: string | null;
}

export interface RawPoseLandmark {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
  presence?: number;
}

export interface PoseLandmarkerAdapter {
  detectForVideo(
    video: HTMLVideoElement,
    timestamp: number
  ): { landmarks: RawPoseLandmark[][] };
  close(): void;
}
