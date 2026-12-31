import type { MotionTrackingStatus } from "../human/MotionOutputAPI.ts";
import type { PoseLandmarkName } from "../human/PoseTypes.ts";

export type AvatarMode = "mirror" | "interactive";

export interface AvatarJointPoint {
  name: PoseLandmarkName;
  /** Canvas X in pixels */
  x: number;
  /** Canvas Y in pixels */
  y: number;
  /** Visual confidence/alpha in [0, 1] */
  alpha: number;
  /** True if freshly observed on this frame; false if gracefully held from recent frame */
  fresh: boolean;
}

export interface AvatarPoseFrame {
  timestamp: number;
  trackingStatus: MotionTrackingStatus;
  mirrored: boolean;
  headRadius: number;
  headCenter: { x: number; y: number } | null;
  joints: Partial<Record<PoseLandmarkName, AvatarJointPoint>>;
  freshJointCount: number;
  heldJointCount: number;
  /** True while one or more reacquired joints are smoothly blending into target position */
  reacquireBlendActive: boolean;
}

export interface AvatarMapperConfig {
  /** Duration (ms) a temporarily lost joint is held at its last valid position before hiding */
  jointHoldMs: number;
  /** Duration (ms) to smoothly blend a reacquired joint back into position to prevent sudden jumps */
  reacquireBlendMs: number;
  /** Minimum normalized distance jump before triggering reacquire blend */
  reacquireBlendMinJump: number;
  /** Minimum visual confidence threshold */
  minConfidence: number;
  /** Padding around canvas edges in normalized units [0, 0.2] */
  stagePadding: number;
}

export function createDefaultAvatarMapperConfig(): AvatarMapperConfig {
  return {
    jointHoldMs: 350,
    reacquireBlendMs: 150,
    reacquireBlendMinJump: 0.04,
    minConfidence: 0.35,
    stagePadding: 0.06,
  };
}
