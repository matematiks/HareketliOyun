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

interface HeldJointRecord {
  normX: number;
  normY: number;
  confidence: number;
  lastSeenAt: number;
}

/**
 * Pure mapper converting MotionOutputAPI ContinuousMotionState into 2D stickman canvas joints.
 * Gracefully holds temporarily dropped joints for a bounded window so limbs never jump uncontrollably.
 */
export class AvatarPoseMapper {
  private readonly config: AvatarMapperConfig;
  private heldJoints = new Map<PoseLandmarkName, HeldJointRecord>();

  constructor(partialConfig?: Partial<AvatarMapperConfig>) {
    this.config = { ...createDefaultAvatarMapperConfig(), ...partialConfig };
  }

  public reset(): void {
    this.heldJoints.clear();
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

    const joints: Partial<Record<PoseLandmarkName, AvatarJointPoint>> = {};
    let freshJointCount = 0;
    let heldJointCount = 0;

    for (const name of AVATAR_JOINT_NAMES) {
      const joint = state.joints[name];
      if (
        joint &&
        joint.valid &&
        joint.position &&
        joint.confidence >= this.config.minConfidence
      ) {
        const normX = joint.position.x;
        const normY = joint.position.y;
        this.heldJoints.set(name, {
          normX,
          normY,
          confidence: joint.confidence,
          lastSeenAt: state.timestamp,
        });
        joints[name] = {
          name,
          x: padX + normX * usableW,
          y: padY + normY * usableH,
          alpha: Math.max(0.45, Math.min(1, joint.confidence)),
          fresh: true,
        };
        freshJointCount += 1;
        continue;
      }

      const held = this.heldJoints.get(name);
      if (held) {
        const ageMs = state.timestamp - held.lastSeenAt;
        if (ageMs >= 0 && ageMs <= this.config.jointHoldMs) {
          const decay = 1 - ageMs / this.config.jointHoldMs;
          joints[name] = {
            name,
            x: padX + held.normX * usableW,
            y: padY + held.normY * usableH,
            alpha: Number(Math.max(0.18, decay * 0.65).toFixed(3)),
            fresh: false,
          };
          heldJointCount += 1;
        } else {
          this.heldJoints.delete(name);
        }
      }
    }

    const { headCenter, headRadius } = this.computeHeadGeometry(
      joints,
      canvasWidth,
      canvasHeight
    );

    return {
      timestamp: state.timestamp,
      trackingStatus: state.trackingStatus,
      mirrored: state.coordinateSpace.mirrored,
      headRadius,
      headCenter,
      joints,
      freshJointCount,
      heldJointCount,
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

    let headRadius = Math.max(14, Math.min(canvasWidth, canvasHeight) * 0.055);
    if (lEar && rEar) {
      headRadius = Math.max(12, Math.min(48, Math.hypot(lEar.x - rEar.x, lEar.y - rEar.y) * 0.62));
    } else if (lShoulder && rShoulder) {
      const shoulderDist = Math.hypot(lShoulder.x - rShoulder.x, lShoulder.y - rShoulder.y);
      headRadius = Math.max(12, Math.min(46, shoulderDist * 0.28));
    }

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
