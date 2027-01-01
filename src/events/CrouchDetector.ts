import type { ContinuousMotionState } from "../human/MotionOutputAPI.ts";
import type { PoseLandmarkName } from "../human/PoseTypes.ts";
import { REFERENCE_ASPECT_RATIO } from "./IsotropicCoords.ts";
import type {
  ActionDetector,
  ActionDetectorContext,
  MotionEvent,
  MotionEventEndReason,
} from "./MotionEventsAPI.ts";
import { PostureReference } from "./PostureReference.ts";

/**
 * CROUCH detector sharing a per-player PostureReference with lateral MOVE detectors.
 * Requires both hip and shoulder vertical drop relative to calibrated standing posture,
 * preserves standing calibration across brief tracking losses, adapts upward if started seated,
 * and freezes baseline while crouching.
 */
export class CrouchDetector implements ActionDetector {
  public readonly action = "CROUCH" as const;
  public readonly requiredJoints: readonly PoseLandmarkName[] = [
    "left_shoulder",
    "right_shoulder",
    "left_hip",
    "right_hip",
  ];

  private readonly sharedRef: PostureReference;

  private active = false;
  private confirmStartedAt: number | null = null;
  private lastValidAt: number | null = null;
  private cooldownUntil = -Infinity;
  private lastConfidence = 0;
  private lastPosition: { x: number; y: number } | undefined;

  constructor(sharedRef?: PostureReference) {
    this.sharedRef = sharedRef ?? new PostureReference();
  }

  public isCalibrated(): boolean {
    return this.sharedRef.isCrouchCalibrated();
  }

  public isActive(): boolean {
    return this.active;
  }

  /**
   * Clears transient crouch state while keeping shared standing posture reference intact
   * across brief losses. Explicit full resets clear PostureReference via pipeline/manual reset.
   */
  public reset(): void {
    this.active = false;
    this.confirmStartedAt = null;
    this.lastValidAt = null;
    this.cooldownUntil = -Infinity;
    this.lastConfidence = 0;
    this.lastPosition = undefined;
    this.sharedRef.activeCrouch = false;
    this.sharedRef.setConfirmingCrouch(false);
  }

  public forceEnd(
    timestamp: number,
    reason: MotionEventEndReason,
    context: ActionDetectorContext
  ): MotionEvent | null {
    if (!this.active) return null;
    const conf = Math.max(0.4, this.lastConfidence);
    const pos = this.lastPosition;
    this.active = false;
    this.sharedRef.activeCrouch = false;
    this.sharedRef.setConfirmingCrouch(false);
    this.confirmStartedAt = null;
    this.lastValidAt = null;
    this.cooldownUntil = timestamp + context.thresholds.cooldownMs;
    return context.createEvent({
      action: this.action,
      phase: "ended",
      endReason: reason,
      confidence: conf,
      timestamp,
      position: pos,
    });
  }

  public process(
    state: ContinuousMotionState,
    context: ActionDetectorContext
  ): MotionEvent[] {
    const ts = state.timestamp;
    const { minJointConfidence, minConfirmMs, occlusionGraceMs, cooldownMs } =
      context.thresholds;
    const obs = this.sharedRef.observeFrame(state, minJointConfidence);

    if (!obs.validForCrouch) {
      this.confirmStartedAt = null;
      this.sharedRef.setConfirmingCrouch(false);
      if (state.trackingStatus === "lost") {
        this.sharedRef.markLost(ts);
      }
      if (this.active) {
        const missingMs =
          this.lastValidAt !== null ? ts - this.lastValidAt : occlusionGraceMs + 1;
        if (missingMs > occlusionGraceMs) {
          this.sharedRef.markLost(ts);
          return [this.forceEnd(ts, "lost", context)!];
        }
      }
      return [];
    }

    this.lastValidAt = ts;
    this.lastConfidence = obs.crouchConfidence;
    this.lastPosition = { x: obs.centerX, y: obs.hipY };

    if (!this.sharedRef.isCrouchCalibrated()) {
      this.confirmStartedAt = null;
      this.sharedRef.setConfirmingCrouch(false);
      return [];
    }

    const baseHipY = this.sharedRef.standingHipY!;
    const baseShoulderY = this.sharedRef.standingShoulderY!;
    const baseScale = this.sharedRef.standingScale!;

    const scaleRatio = baseScale > 0 ? obs.scale / baseScale : 1;
    const effectiveScale = Math.max(baseScale, obs.scale);
    const hipDropNorm = (obs.hipY - baseHipY) / effectiveScale;
    const shoulderDropNorm = (obs.shoulderY - baseShoulderY) / effectiveScale;
    // Perspective approach grows apparent torso scale while shoulders do not crouch downward together with hips
    const isPerspectiveGrowth =
      scaleRatio >= 1.12 &&
      obs.shoulderY - baseShoulderY < (obs.scale - baseScale) * 1.15;

    if (!this.active) {
      if (ts < this.cooldownUntil) {
        this.confirmStartedAt = null;
        this.sharedRef.setConfirmingCrouch(false);
        context.onDiagnostic?.({
          timestamp: ts,
          action: this.action,
          decision: "rejected",
          rejectionReason: "crouch:cooldown",
          scale: Number(obs.scale.toFixed(4)),
          scaleRatio: Number(scaleRatio.toFixed(4)),
          hipDropNorm: Number(hipDropNorm.toFixed(4)),
          shoulderDropNorm: Number(shoulderDropNorm.toFixed(4)),
        });
        return [];
      }

      if (isPerspectiveGrowth) {
        this.confirmStartedAt = null;
        this.sharedRef.setConfirmingCrouch(false);
        context.onDiagnostic?.({
          timestamp: ts,
          action: this.action,
          decision: "rejected",
          rejectionReason: "crouch:scale-growth",
          scale: Number(obs.scale.toFixed(4)),
          scaleRatio: Number(scaleRatio.toFixed(4)),
          hipDropNorm: Number(hipDropNorm.toFixed(4)),
          shoulderDropNorm: Number(shoulderDropNorm.toFixed(4)),
        });
        return [];
      }

      const movingLaterally =
        this.sharedRef.activeOwner !== null ||
        Math.abs(obs.isoVx) >= 0.18 * REFERENCE_ASPECT_RATIO;
      if (movingLaterally) {
        this.confirmStartedAt = null;
        this.sharedRef.setConfirmingCrouch(false);
        context.onDiagnostic?.({
          timestamp: ts,
          action: this.action,
          decision: "rejected",
          rejectionReason: "crouch:moving-laterally",
          scale: Number(obs.scale.toFixed(4)),
          scaleRatio: Number(scaleRatio.toFixed(4)),
          hipDropNorm: Number(hipDropNorm.toFixed(4)),
          shoulderDropNorm: Number(shoulderDropNorm.toFixed(4)),
        });
        return [];
      }

      const passesEnter = hipDropNorm >= 0.26 && shoulderDropNorm >= 0.22;
      if (passesEnter) {
        this.sharedRef.setConfirmingCrouch(true);
        if (this.confirmStartedAt === null) {
          this.confirmStartedAt = ts;
        }
        if (ts - this.confirmStartedAt >= minConfirmMs) {
          this.active = true;
          this.sharedRef.activeCrouch = true;
          this.sharedRef.setConfirmingCrouch(false);
          this.confirmStartedAt = null;
          context.onDiagnostic?.({
            timestamp: ts,
            action: this.action,
            decision: "started",
            scale: Number(obs.scale.toFixed(4)),
            scaleRatio: Number(scaleRatio.toFixed(4)),
            hipDropNorm: Number(hipDropNorm.toFixed(4)),
            shoulderDropNorm: Number(shoulderDropNorm.toFixed(4)),
          });
          return [
            context.createEvent({
              action: this.action,
              phase: "started",
              confidence: obs.crouchConfidence,
              timestamp: ts,
              magnitude: Number(Math.min(hipDropNorm, shoulderDropNorm).toFixed(4)),
              position: { x: obs.centerX, y: obs.hipY },
            }),
          ];
        }
        context.onDiagnostic?.({
          timestamp: ts,
          action: this.action,
          decision: "suppressed",
          rejectionReason: "crouch:confirming",
          scale: Number(obs.scale.toFixed(4)),
          scaleRatio: Number(scaleRatio.toFixed(4)),
          hipDropNorm: Number(hipDropNorm.toFixed(4)),
          shoulderDropNorm: Number(shoulderDropNorm.toFixed(4)),
        });
      } else {
        this.confirmStartedAt = null;
        this.sharedRef.setConfirmingCrouch(false);
        const reason =
          hipDropNorm >= 0.26
            ? "crouch:low-shoulder-drop"
            : shoulderDropNorm >= 0.22
              ? "crouch:low-hip-drop"
              : "crouch:low-drop";
        context.onDiagnostic?.({
          timestamp: ts,
          action: this.action,
          decision: "rejected",
          rejectionReason: reason,
          scale: Number(obs.scale.toFixed(4)),
          scaleRatio: Number(scaleRatio.toFixed(4)),
          hipDropNorm: Number(hipDropNorm.toFixed(4)),
          shoulderDropNorm: Number(shoulderDropNorm.toFixed(4)),
        });
      }
      return [];
    }

    // Active crouch: exit when standing back up or if perspective approach expanded scale upright
    if (hipDropNorm <= 0.12 || shoulderDropNorm <= 0.1 || isPerspectiveGrowth) {
      this.active = false;
      this.sharedRef.activeCrouch = false;
      this.cooldownUntil = ts + cooldownMs;
      context.onDiagnostic?.({
        timestamp: ts,
        action: this.action,
        decision: "ended",
        scale: Number(obs.scale.toFixed(4)),
        scaleRatio: Number(scaleRatio.toFixed(4)),
        hipDropNorm: Number(hipDropNorm.toFixed(4)),
        shoulderDropNorm: Number(shoulderDropNorm.toFixed(4)),
      });
      return [
        context.createEvent({
          action: this.action,
          phase: "ended",
          endReason: "completed",
          confidence: obs.crouchConfidence,
          timestamp: ts,
          position: { x: obs.centerX, y: obs.hipY },
        }),
      ];
    }

    return [
      context.createEvent({
        action: this.action,
        phase: "ongoing",
        confidence: obs.crouchConfidence,
        timestamp: ts,
        magnitude: Number(Math.min(hipDropNorm, shoulderDropNorm).toFixed(4)),
        position: { x: obs.centerX, y: obs.hipY },
      }),
    ];
  }
}
