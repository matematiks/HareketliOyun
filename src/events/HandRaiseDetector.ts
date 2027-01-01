import type { ContinuousMotionState } from "../human/MotionOutputAPI.ts";
import type { PoseLandmarkName } from "../human/PoseTypes.ts";
import { resolveIsotropicBodyScale } from "./IsotropicCoords.ts";
import type {
  ActionDetector,
  ActionDetectorContext,
  HandSide,
  MotionEvent,
  MotionEventEndReason,
} from "./MotionEventsAPI.ts";

interface ArmRaiseState {
  active: boolean;
  confirmStartedAt: number | null;
  lastValidAt: number | null;
  cooldownUntil: number;
  lastConfidence: number;
  lastPosition: { x: number; y: number } | null;
}

function createArmState(): ArmRaiseState {
  return {
    active: false,
    confirmStartedAt: null,
    lastValidAt: null,
    cooldownUntil: -Infinity,
    lastConfidence: 0,
    lastPosition: null,
  };
}

/**
 * Detects HAND_RAISE independently for left/right arms and deterministically combines into side="both".
 */
export class HandRaiseDetector implements ActionDetector {
  public readonly action = "HAND_RAISE" as const;
  public readonly requiredJoints: readonly PoseLandmarkName[] = [
    "left_shoulder",
    "right_shoulder",
    "left_wrist",
    "right_wrist",
  ];

  private left = createArmState();
  private right = createArmState();
  private currentSide: HandSide | null = null;

  public isActive(): boolean {
    return this.left.active || this.right.active;
  }

  public reset(): void {
    this.left = createArmState();
    this.right = createArmState();
    this.currentSide = null;
  }

  public forceEnd(
    timestamp: number,
    reason: MotionEventEndReason,
    context: ActionDetectorContext
  ): MotionEvent | null {
    if (!this.isActive()) return null;
    const prevSide = this.currentSide ?? this.resolveSide() ?? "both";
    const conf = Math.max(this.left.lastConfidence, this.right.lastConfidence, 0.4);
    const pos = this.right.lastPosition ?? this.left.lastPosition ?? undefined;
    this.reset();
    return context.createEvent({
      action: this.action,
      phase: "ended",
      endReason: reason,
      confidence: conf,
      timestamp,
      side: prevSide,
      position: pos,
    });
  }

  public process(
    state: ContinuousMotionState,
    context: ActionDetectorContext
  ): MotionEvent[] {
    const scale = Math.max(0.16, resolveIsotropicBodyScale(state));
    const enterDeltaY = 0.35 * scale;
    const exitDeltaY = 0.05 * scale;
    const wasActive = this.isActive();
    const prevSide = this.currentSide;

    const leftLoss = this.updateArm(
      this.left,
      state,
      "left_shoulder",
      "left_wrist",
      enterDeltaY,
      exitDeltaY,
      context
    );
    const rightLoss = this.updateArm(
      this.right,
      state,
      "right_shoulder",
      "right_wrist",
      enterDeltaY,
      exitDeltaY,
      context
    );

    const nowActive = this.isActive();
    const activeSide = this.resolveSide();

    if (!wasActive && nowActive && activeSide) {
      this.currentSide = activeSide;
      context.onDiagnostic?.({
        timestamp: state.timestamp,
        action: this.action,
        decision: "started",
        scale: Number(scale.toFixed(4)),
        heightAboveShoulderNorm: Number(this.maxHeightAboveShoulderNorm(state, scale).toFixed(4)),
        side: activeSide,
      });
      return [
        context.createEvent({
          action: this.action,
          phase: "started",
          confidence: this.resolveConfidence(),
          timestamp: state.timestamp,
          side: activeSide,
          position: this.resolvePosition(),
        }),
      ];
    }

    if (wasActive && nowActive && activeSide) {
      this.currentSide = activeSide;
      return [
        context.createEvent({
          action: this.action,
          phase: "ongoing",
          confidence: this.resolveConfidence(),
          timestamp: state.timestamp,
          side: activeSide,
          position: this.resolvePosition(),
        }),
      ];
    }

    if (wasActive && !nowActive) {
      const endReason: MotionEventEndReason =
        leftLoss || rightLoss ? "lost" : "completed";
      this.currentSide = null;
      return [
        context.createEvent({
          action: this.action,
          phase: "ended",
          endReason,
          confidence: this.resolveConfidence(),
          timestamp: state.timestamp,
          side: prevSide ?? "both",
          position: this.resolvePosition(),
        }),
      ];
    }

    if (!wasActive && !nowActive && context.onDiagnostic) {
      const hNorm = this.maxHeightAboveShoulderNorm(state, scale);
      const anyConfirming =
        this.left.confirmStartedAt !== null || this.right.confirmStartedAt !== null;
      const inCooldown =
        state.timestamp < this.left.cooldownUntil &&
        state.timestamp < this.right.cooldownUntil;
      context.onDiagnostic({
        timestamp: state.timestamp,
        action: this.action,
        decision: anyConfirming ? "suppressed" : "rejected",
        rejectionReason: anyConfirming
          ? "hand:confirming"
          : inCooldown
            ? "hand:cooldown"
            : "hand:below-threshold",
        scale: Number(scale.toFixed(4)),
        heightAboveShoulderNorm: Number(hNorm.toFixed(4)),
      });
    }

    return [];
  }

  private maxHeightAboveShoulderNorm(
    state: ContinuousMotionState,
    scale: number
  ): number {
    let best = -1;
    for (const [sName, wName] of [
      ["left_shoulder", "left_wrist"],
      ["right_shoulder", "right_wrist"],
    ] as const) {
      const s = state.joints[sName];
      const w = state.joints[wName];
      if (s.valid && w.valid && s.position && w.position && scale > 0) {
        best = Math.max(best, (s.position.y - w.position.y) / scale);
      }
    }
    return best;
  }

  private updateArm(
    arm: ArmRaiseState,
    state: ContinuousMotionState,
    shoulderName: PoseLandmarkName,
    wristName: PoseLandmarkName,
    enterDeltaY: number,
    exitDeltaY: number,
    context: ActionDetectorContext
  ): boolean {
    const { minJointConfidence, minConfirmMs, occlusionGraceMs, cooldownMs } =
      context.thresholds;
    const shoulder = state.joints[shoulderName];
    const wrist = state.joints[wristName];
    const ts = state.timestamp;

    const valid =
      shoulder.valid &&
      wrist.valid &&
      shoulder.position !== null &&
      wrist.position !== null &&
      shoulder.confidence >= minJointConfidence &&
      wrist.confidence >= minJointConfidence;

    if (!valid || !shoulder.position || !wrist.position) {
      arm.confirmStartedAt = null;
      if (arm.active) {
        const missingMs =
          arm.lastValidAt !== null ? ts - arm.lastValidAt : occlusionGraceMs + 1;
        if (missingMs > occlusionGraceMs) {
          arm.active = false;
          arm.cooldownUntil = ts + cooldownMs;
          return true; // ended due to lost occlusion
        }
      }
      return false;
    }

    arm.lastValidAt = ts;
    arm.lastConfidence = Math.min(shoulder.confidence, wrist.confidence);
    arm.lastPosition = { x: wrist.position.x, y: wrist.position.y };

    const heightAboveShoulder = shoulder.position.y - wrist.position.y;

    if (!arm.active) {
      if (ts < arm.cooldownUntil) {
        arm.confirmStartedAt = null;
        return false;
      }
      if (heightAboveShoulder >= enterDeltaY) {
        if (arm.confirmStartedAt === null) {
          arm.confirmStartedAt = ts;
        }
        if (ts - arm.confirmStartedAt >= minConfirmMs) {
          arm.active = true;
          arm.confirmStartedAt = null;
        }
      } else {
        arm.confirmStartedAt = null;
      }
      return false;
    }

    // Active: apply hysteresis exit threshold
    if (heightAboveShoulder <= exitDeltaY) {
      arm.active = false;
      arm.cooldownUntil = ts + cooldownMs;
    }
    return false;
  }

  private resolveSide(): HandSide | null {
    if (this.left.active && this.right.active) return "both";
    if (this.left.active) return "left";
    if (this.right.active) return "right";
    return null;
  }

  private resolveConfidence(): number {
    if (this.left.active && this.right.active) {
      return (this.left.lastConfidence + this.right.lastConfidence) / 2;
    }
    if (this.left.active) return this.left.lastConfidence;
    if (this.right.active) return this.right.lastConfidence;
    return Math.max(this.left.lastConfidence, this.right.lastConfidence, 0.4);
  }

  private resolvePosition(): { x: number; y: number } | undefined {
    if (this.left.active && this.right.active && this.left.lastPosition && this.right.lastPosition) {
      return {
        x: (this.left.lastPosition.x + this.right.lastPosition.x) / 2,
        y: (this.left.lastPosition.y + this.right.lastPosition.y) / 2,
      };
    }
    if (this.left.active && this.left.lastPosition) return this.left.lastPosition;
    if (this.right.active && this.right.lastPosition) return this.right.lastPosition;
    return this.right.lastPosition ?? this.left.lastPosition ?? undefined;
  }
}
