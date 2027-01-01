import type { ContinuousMotionState } from "../human/MotionOutputAPI.ts";
import type { PoseLandmarkName } from "../human/PoseTypes.ts";
import {
  REFERENCE_ASPECT_RATIO,
  resolveAspectRatio,
  toIsotropicX,
} from "./IsotropicCoords.ts";
import type {
  ActionDetector,
  ActionDetectorContext,
  MotionEvent,
  MotionEventEndReason,
} from "./MotionEventsAPI.ts";

interface StandingCalibrationSample {
  hipY: number;
  shoulderY: number;
  scale: number;
  centerX: number;
}

const CALIBRATION_WINDOW_FRAMES = 4;

/**
 * Self-contained CROUCH detector with independent standing baseline calibration.
 * Requires both hip and shoulder vertical drop relative to standing calibration (rejecting head/slouch false positives),
 * preserves standing reference across tracking loss, and evaluates horizontal relocation cleanly.
 */
export class CrouchDetector implements ActionDetector {
  public readonly action = "CROUCH" as const;
  public readonly requiredJoints: readonly PoseLandmarkName[] = [
    "left_shoulder",
    "right_shoulder",
    "left_hip",
    "right_hip",
  ];

  private standingHipY: number | null = null;
  private standingShoulderY: number | null = null;
  private standingScale: number | null = null;
  private calibratedAtCenterX: number | null = null;
  private calibrationSamples: StandingCalibrationSample[] = [];
  private relocateSamples: StandingCalibrationSample[] = [];

  private active = false;
  private confirmStartedAt: number | null = null;
  private lastValidAt: number | null = null;
  private cooldownUntil = -Infinity;
  private lastConfidence = 0;
  private lastPosition: { x: number; y: number } | undefined;

  public isCalibrated(): boolean {
    return (
      this.standingHipY !== null &&
      this.standingShoulderY !== null &&
      this.standingScale !== null
    );
  }

  public isActive(): boolean {
    return this.active;
  }

  public reset(): void {
    this.standingHipY = null;
    this.standingShoulderY = null;
    this.standingScale = null;
    this.calibratedAtCenterX = null;
    this.calibrationSamples = [];
    this.relocateSamples = [];
    this.active = false;
    this.confirmStartedAt = null;
    this.lastValidAt = null;
    this.cooldownUntil = -Infinity;
    this.lastConfidence = 0;
    this.lastPosition = undefined;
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
    this.confirmStartedAt = null;
    this.lastValidAt = null;
    this.cooldownUntil = timestamp + context.thresholds.cooldownMs;
    if (reason !== "lost") {
      this.calibrationSamples = [];
    }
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

    const lShoulder = state.joints.left_shoulder;
    const rShoulder = state.joints.right_shoulder;
    const lHip = state.joints.left_hip;
    const rHip = state.joints.right_hip;

    const valid =
      lShoulder.valid &&
      rShoulder.valid &&
      lHip.valid &&
      rHip.valid &&
      lShoulder.position !== null &&
      rShoulder.position !== null &&
      lHip.position !== null &&
      rHip.position !== null &&
      lShoulder.confidence >= minJointConfidence &&
      rShoulder.confidence >= minJointConfidence &&
      lHip.confidence >= minJointConfidence &&
      rHip.confidence >= minJointConfidence;

    if (
      !valid ||
      !lShoulder.position ||
      !rShoulder.position ||
      !lHip.position ||
      !rHip.position
    ) {
      this.confirmStartedAt = null;
      if (this.active) {
        const missingMs =
          this.lastValidAt !== null ? ts - this.lastValidAt : occlusionGraceMs + 1;
        if (missingMs > occlusionGraceMs) {
          return [this.forceEnd(ts, "lost", context)!];
        }
      }
      return [];
    }

    const shoulderY = (lShoulder.position.y + rShoulder.position.y) / 2;
    const hipY = (lHip.position.y + rHip.position.y) / 2;
    const centerX =
      state.bodyCenter?.x ?? (lHip.position.x + rHip.position.x) / 2;
    const isoX = toIsotropicX(centerX, resolveAspectRatio(state));
    const scale =
      state.bodyScale !== null && state.bodyScale > 0.08
        ? state.bodyScale
        : Math.max(0.1, Math.abs(hipY - shoulderY));
    const confidence = Math.min(
      lShoulder.confidence,
      rShoulder.confidence,
      lHip.confidence,
      rHip.confidence
    );

    this.lastValidAt = ts;
    this.lastConfidence = confidence;
    this.lastPosition = { x: centerX, y: hipY };

    // Initial standing calibration (emits zero events while calibrating)
    if (!this.isCalibrated()) {
      this.calibrationSamples.push({ hipY, shoulderY, scale, centerX: isoX });
      if (this.calibrationSamples.length > CALIBRATION_WINDOW_FRAMES) {
        this.calibrationSamples.shift();
      }
      if (this.calibrationSamples.length === CALIBRATION_WINDOW_FRAMES) {
        const hips = this.calibrationSamples.map((s) => s.hipY);
        const shoulders = this.calibrationSamples.map((s) => s.shoulderY);
        const hipSpread = Math.max(...hips) - Math.min(...hips);
        const shoulderSpread = Math.max(...shoulders) - Math.min(...shoulders);
        if (hipSpread <= 0.08 * scale && shoulderSpread <= 0.08 * scale) {
          this.standingHipY = hips.reduce((a, b) => a + b, 0) / hips.length;
          this.standingShoulderY =
            shoulders.reduce((a, b) => a + b, 0) / shoulders.length;
          this.standingScale =
            this.calibrationSamples.reduce((a, b) => a + b.scale, 0) /
            this.calibrationSamples.length;
          this.calibratedAtCenterX =
            this.calibrationSamples.reduce((a, b) => a + b.centerX, 0) /
            this.calibrationSamples.length;
        }
      }
      return [];
    }

    const baseHipY = this.standingHipY!;
    const baseShoulderY = this.standingShoulderY!;
    const baseScale = this.standingScale!;

    const hipDropNorm = (hipY - baseHipY) / baseScale;
    const shoulderDropNorm = (shoulderY - baseShoulderY) / baseScale;

    if (!this.active) {
      // Check horizontal relocation while standing upright -> smoothly update baseline without firing CROUCH
      if (
        this.calibratedAtCenterX !== null &&
        Math.abs(isoX - this.calibratedAtCenterX) > 0.45 * REFERENCE_ASPECT_RATIO * baseScale &&
        Math.abs(hipDropNorm) < 0.12 &&
        Math.abs(shoulderDropNorm) < 0.12
      ) {
        this.relocateSamples.push({ hipY, shoulderY, scale, centerX: isoX });
        if (this.relocateSamples.length > CALIBRATION_WINDOW_FRAMES) {
          this.relocateSamples.shift();
        }
        if (this.relocateSamples.length === CALIBRATION_WINDOW_FRAMES) {
          const hips = this.relocateSamples.map((s) => s.hipY);
          const shoulders = this.relocateSamples.map((s) => s.shoulderY);
          if (Math.max(...hips) - Math.min(...hips) <= 0.08 * scale) {
            this.standingHipY = hips.reduce((a, b) => a + b, 0) / hips.length;
            this.standingShoulderY =
              shoulders.reduce((a, b) => a + b, 0) / shoulders.length;
            this.calibratedAtCenterX =
              this.relocateSamples.reduce((a, b) => a + b.centerX, 0) /
              this.relocateSamples.length;
            this.relocateSamples = [];
          }
        }
      } else {
        this.relocateSamples = [];
      }

      if (ts < this.cooldownUntil) {
        this.confirmStartedAt = null;
        return [];
      }

      const passesEnter = hipDropNorm >= 0.26 && shoulderDropNorm >= 0.22;
      if (passesEnter) {
        if (this.confirmStartedAt === null) {
          this.confirmStartedAt = ts;
        }
        if (ts - this.confirmStartedAt >= minConfirmMs) {
          this.active = true;
          this.confirmStartedAt = null;
          return [
            context.createEvent({
              action: this.action,
              phase: "started",
              confidence,
              timestamp: ts,
              magnitude: Number(Math.min(hipDropNorm, shoulderDropNorm).toFixed(4)),
              position: { x: centerX, y: hipY },
            }),
          ];
        }
      } else {
        this.confirmStartedAt = null;
      }
      return [];
    }

    // Active crouch: exit only when standing back up past hysteresis threshold
    if (hipDropNorm <= 0.12 || shoulderDropNorm <= 0.1) {
      this.active = false;
      this.cooldownUntil = ts + cooldownMs;
      return [
        context.createEvent({
          action: this.action,
          phase: "ended",
          endReason: "completed",
          confidence,
          timestamp: ts,
          position: { x: centerX, y: hipY },
        }),
      ];
    }

    return [
      context.createEvent({
        action: this.action,
        phase: "ongoing",
        confidence,
        timestamp: ts,
        magnitude: Number(Math.min(hipDropNorm, shoulderDropNorm).toFixed(4)),
        position: { x: centerX, y: hipY },
      }),
    ];
  }
}
