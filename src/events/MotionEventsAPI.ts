import type { ContinuousMotionState } from "../human/MotionOutputAPI.ts";
import type { PoseLandmarkName } from "../human/PoseTypes.ts";
import type { PostureReference } from "./PostureReference.ts";

export const MOTION_EVENTS_API_VERSION = "0.1.0" as const;

export type MotionActionType =
  | "HAND_RAISE"
  | "REACH_LEFT"
  | "REACH_RIGHT"
  | "MOVE_LEFT"
  | "MOVE_RIGHT"
  | "CROUCH"
  | "JUMP";

export type MotionEventPhase = "started" | "ongoing" | "ended";

export type MotionEventEndReason = "completed" | "lost" | "timeout" | "reset";

export type HandSide = "left" | "right" | "both";

export interface MotionEvent {
  /** Deterministic unique event identifier */
  eventId: string;
  apiVersion: typeof MOTION_EVENTS_API_VERSION;
  playerId: string;
  action: MotionActionType;
  phase: MotionEventPhase;
  /** Present when phase === "ended" to distinguish completion from loss or timeout */
  endReason?: MotionEventEndReason;
  /** Event confidence score in [0, 1] */
  confidence: number;
  /** Monotonic performance.now() timestamp in ms */
  timestamp: number;
  side?: HandSide;
  magnitude?: number;
  position?: { x: number; y: number };
}

export interface MotionEventDraft {
  action: MotionActionType;
  phase: MotionEventPhase;
  endReason?: MotionEventEndReason;
  confidence: number;
  timestamp: number;
  side?: HandSide;
  magnitude?: number;
  position?: { x: number; y: number };
}

export interface MotionEventThresholdsConfig {
  minJointConfidence: number;
  occlusionGraceMs: number;
  minConfirmMs: number;
  cooldownMs: number;
  /** Frame gap threshold (ms) above which stale confirmation/history resets to avoid false triggers */
  maxFrameGapMs: number;
  /** Explicitly marks thresholds as provisional until real-device calibration */
  calibrationStatus: "provisional-synthetic";
}

export function createDefaultMotionEventThresholds(): MotionEventThresholdsConfig {
  return {
    minJointConfidence: 0.45,
    occlusionGraceMs: 200,
    minConfirmMs: 80,
    cooldownMs: 180,
    maxFrameGapMs: 250,
    calibrationStatus: "provisional-synthetic",
  };
}

export type DiagnosticDecision =
  | "started"
  | "ongoing"
  | "ended"
  | "rejected"
  | "suppressed"
  | "calibrating";

export interface DetectorDiagnosticEntry {
  timestamp: number;
  action: MotionActionType;
  testStage?: string;
  testSubphase?: string;
  decision: DiagnosticDecision;
  rejectionReason?: string;
  signedDx?: number;
  signedVx?: number;
  scale?: number;
  scaleRatio?: number;
  hipDropNorm?: number;
  shoulderDropNorm?: number;
  heightAboveShoulderNorm?: number;
  reachDxCenterNorm?: number;
  reachDxShoulderNorm?: number;
  reachCosAngle?: number;
  side?: HandSide;
}

export interface ActionDetectorContext {
  playerId: string;
  thresholds: MotionEventThresholdsConfig;
  createEvent: (draft: MotionEventDraft) => MotionEvent;
  onDiagnostic?: (entry: DetectorDiagnosticEntry) => void;
}

/**
 * Contract for an independent motion action detector.
 * Each detector owns its own state machine, hysteresis, start/end decisions, and cooldown.
 */
export interface ActionDetector {
  readonly action: MotionActionType;
  readonly requiredJoints: readonly PoseLandmarkName[];
  isActive(): boolean;
  process(
    state: ContinuousMotionState,
    context: ActionDetectorContext
  ): MotionEvent[];
  forceEnd(timestamp: number, reason: MotionEventEndReason, context: ActionDetectorContext): MotionEvent | null;
  reset(): void;
}

export type ActionDetectorFactory = (
  thresholds: MotionEventThresholdsConfig,
  postureRef?: PostureReference
) => ActionDetector;

export type MotionEventListener = (event: MotionEvent) => void;
export type DetectorErrorListener = (
  error: unknown,
  action: MotionActionType,
  playerId: string
) => void;
