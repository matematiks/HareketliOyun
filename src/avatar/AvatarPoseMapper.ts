import type { ContinuousMotionState } from "../human/MotionOutputAPI.ts";
import type { PoseLandmarkName } from "../human/PoseTypes.ts";
import {
  createDefaultAvatarMapperConfig,
  type AvatarJointPoint,
  type AvatarMapperConfig,
  type AvatarPoseFrame,
} from "./AvatarTypes.ts";

const AVATAR_JOINT_NAMES: readonly PoseLandmarkName[] = [
  "nose",
  "left_ear",
  "right_ear",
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
];

const PARENT_REQUIREMENTS: ReadonlyArray<
  readonly [child: PoseLandmarkName, parent: PoseLandmarkName]
> = [
  ["left_index", "left_wrist"],
  ["left_pinky", "left_wrist"],
  ["left_thumb", "left_wrist"],
  ["right_index", "right_wrist"],
  ["right_pinky", "right_wrist"],
  ["right_thumb", "right_wrist"],
  ["left_heel", "left_ankle"],
  ["left_foot_index", "left_ankle"],
  ["right_heel", "right_ankle"],
  ["right_foot_index", "right_ankle"],
];

interface JointMemory {
  normX: number;
  normY: number;
  confidence: number;
  lastSeenAt: number;
  wasFresh: boolean;
  expired: boolean;
  blendOriginX: number;
  blendOriginY: number;
  blendStartedAt: number | null;
}

/**
 * Pure mapper converting MotionOutputAPI ContinuousMotionState into 2D stickman canvas joints.
 * - Gracefully holds temporarily dropped joints for a bounded window so limbs never jump to (0,0).
 * - Smoothly blends reacquired joints over reacquireBlendMs without adding lag to continuous tracking.
 * - Enforces parent-child joint consistency and smoothed head radius.
 */
export class AvatarPoseMapper {
  private readonly config: AvatarMapperConfig;
  private jointMemory = new Map<PoseLandmarkName, JointMemory>();
  private smoothedHeadRadius: number | null = null;

  constructor(partialConfig?: Partial<AvatarMapperConfig>) {
    this.config = { ...createDefaultAvatarMapperConfig(), ...partialConfig };
  }

  public reset(): void {
    this.jointMemory.clear();
    this.smoothedHeadRadius = null;
  }

  public map(
    state: ContinuousMotionState,
    canvasWidth: number,
    canvasHeight: number
  ): AvatarPoseFrame {
    const padX = canvasWidth * this.config.stagePadding;
    const padY = canvasHeight * this.config.stagePadding;
    const usableW = Math.max(1, canvasWidth - padX * 2);
    const usableH = Math.max(1, canvasHeight - padY * 2);
    const ts = Number.isFinite(state.timestamp) ? state.timestamp : 0;

    const joints: Partial<Record<PoseLandmarkName, AvatarJointPoint>> = {};
    let freshJointCount = 0;
    let heldJointCount = 0;
    let reacquireBlendActive = false;

    for (const name of AVATAR_JOINT_NAMES) {
      const joint = state.joints[name];
      const hasValidCoords =
        Boolean(joint) &&
        joint.valid &&
        joint.position !== null &&
        Number.isFinite(joint.position.x) &&
        Number.isFinite(joint.position.y) &&
        joint.confidence >= this.config.minConfidence;

      if (hasValidCoords && joint?.position) {
        const targetX = joint.position.x;
        const targetY = joint.position.y;
        const prev = this.jointMemory.get(name);

        let outX = targetX;
        let outY = targetY;
        let blendOriginX = targetX;
        let blendOriginY = targetY;
        let blendStartedAt: number | null = null;

        if (prev) {
          if (!prev.wasFresh && !prev.expired && this.config.reacquireBlendMs > 0) {
            const jumpDist = Math.hypot(targetX - prev.normX, targetY - prev.normY);
            if (jumpDist >= this.config.reacquireBlendMinJump) {
              const dtStep = Math.max(16, Math.min(this.config.reacquireBlendMs * 0.4, ts - prev.lastSeenAt));
              blendOriginX = prev.normX;
              blendOriginY = prev.normY;
              blendStartedAt = ts - dtStep;
            }
          } else if (prev.blendStartedAt !== null && this.config.reacquireBlendMs > 0) {
            const elapsed = Math.max(0, ts - prev.blendStartedAt);
            if (elapsed < this.config.reacquireBlendMs) {
              blendOriginX = prev.blendOriginX;
              blendOriginY = prev.blendOriginY;
              blendStartedAt = prev.blendStartedAt;
            }
          }

          if (blendStartedAt !== null) {
            const rawT = Math.max(
              0,
              Math.min(1, (ts - blendStartedAt) / this.config.reacquireBlendMs)
            );
            // Ease-out quadratic for snappy settle without abrupt jump
            const t = 1 - (1 - rawT) * (1 - rawT);
            outX = blendOriginX + (targetX - blendOriginX) * t;
            outY = blendOriginY + (targetY - blendOriginY) * t;
            if (rawT < 1) {
              reacquireBlendActive = true;
            } else {
              blendStartedAt = null;
            }
          }
        }

        this.jointMemory.set(name, {
          normX: outX,
          normY: outY,
          confidence: joint.confidence,
          lastSeenAt: ts,
          wasFresh: true,
          expired: false,
          blendOriginX,
          blendOriginY,
          blendStartedAt,
        });

        joints[name] = {
          name,
          x: padX + outX * usableW,
          y: padY + outY * usableH,
          alpha: Math.max(0.45, Math.min(1, joint.confidence)),
          fresh: true,
        };
        freshJointCount += 1;
        continue;
      }

      const held = this.jointMemory.get(name);
      if (held) {
        const ageMs = Math.max(0, ts - held.lastSeenAt);
        if (ageMs <= this.config.jointHoldMs) {
          const decay = 1 - ageMs / Math.max(1, this.config.jointHoldMs);
          held.wasFresh = false;
          held.expired = false;
          held.blendStartedAt = null;
          joints[name] = {
            name,
            x: padX + held.normX * usableW,
            y: padY + held.normY * usableH,
            alpha: Number(Math.max(0.18, decay * 0.65).toFixed(3)),
            fresh: false,
          };
          heldJointCount += 1;
        } else {
          // Expired cleanly: mark expired so reappearance starts directly at the new pose without sliding from stale history.
          held.wasFresh = false;
          held.expired = true;
          held.blendStartedAt = null;
        }
      }
    }

    // Enforce parent-child consistency so orphaned hand/foot dots never float disconnected
    for (const [child, parent] of PARENT_REQUIREMENTS) {
      if (joints[child] && !joints[parent]) {
        if (joints[child]!.fresh) {
          freshJointCount = Math.max(0, freshJointCount - 1);
        } else {
          heldJointCount = Math.max(0, heldJointCount - 1);
        }
        delete joints[child];
      }
    }

    const { headCenter, headRadius } = this.computeHeadGeometry(
      joints,
      canvasWidth,
      canvasHeight
    );

    return {
      timestamp: ts,
      trackingStatus: state.trackingStatus,
      mirrored: state.coordinateSpace.mirrored,
      headRadius,
      headCenter,
      joints,
      freshJointCount,
      heldJointCount,
      reacquireBlendActive,
    };
  }

  private computeHeadGeometry(
    joints: Partial<Record<PoseLandmarkName, AvatarJointPoint>>,
    canvasWidth: number,
    canvasHeight: number
  ): { headCenter: { x: number; y: number } | null; headRadius: number } {
    const nose = joints.nose;
    const lShoulder = joints.left_shoulder;
    const rShoulder = joints.right_shoulder;
    const lEar = joints.left_ear;
    const rEar = joints.right_ear;

    let targetRadius = Math.max(14, Math.min(canvasWidth, canvasHeight) * 0.055);
    if (lShoulder && rShoulder) {
      const shoulderDist = Math.hypot(lShoulder.x - rShoulder.x, lShoulder.y - rShoulder.y);
      targetRadius = Math.max(14, Math.min(46, shoulderDist * 0.28));
    } else if (lEar && rEar) {
      targetRadius = Math.max(14, Math.min(46, Math.hypot(lEar.x - rEar.x, lEar.y - rEar.y) * 0.62));
    }

    if (this.smoothedHeadRadius === null) {
      this.smoothedHeadRadius = targetRadius;
    } else {
      this.smoothedHeadRadius = this.smoothedHeadRadius * 0.75 + targetRadius * 0.25;
    }
    const headRadius = Number(this.smoothedHeadRadius.toFixed(2));

    if (nose) {
      return {
        headCenter: { x: nose.x, y: nose.y - headRadius * 0.12 },
        headRadius,
      };
    }

    if (lShoulder && rShoulder) {
      return {
        headCenter: {
          x: (lShoulder.x + rShoulder.x) / 2,
          y: (lShoulder.y + rShoulder.y) / 2 - headRadius * 1.45,
        },
        headRadius,
      };
    }

    return { headCenter: null, headRadius };
  }
}
