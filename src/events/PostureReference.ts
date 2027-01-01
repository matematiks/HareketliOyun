import type { ContinuousMotionState } from "../human/MotionOutputAPI.ts";
import {
  REFERENCE_ASPECT_RATIO,
  resolveAspectRatio,
  resolveIsotropicBodyScale,
  toIsotropicVx,
  toIsotropicX,
} from "./IsotropicCoords.ts";

export type PostureCalibrationStatus = "waiting" | "counting-down" | "calibrated";

export interface PostureObservation {
  validForMove: boolean;
  validForCrouch: boolean;
  timestamp: number;
  shoulderY: number;
  hipY: number;
  centerX: number;
  centerY: number;
  isoX: number;
  isoVx: number;
  scale: number;
  moveConfidence: number;
  crouchConfidence: number;
}

interface CalibSample {
  isoX: number;
  scale: number;
  hipY: number;
  shoulderY: number;
  hasHips: boolean;
}

const CALIBRATION_WINDOW_FRAMES = 4;
/** Brief tracking loss window (ms) across which standing posture baseline is preserved. */
export const SHORT_LOSS_PRESERVE_MS = 5000;
const EMA_TAU_X_SEC = 0.45;
const EMA_TAU_Y_SEC = 2.5;

/**
 * Shared per-player standing posture reference consumed by LateralMoveDetector (MOVE_LEFT/MOVE_RIGHT)
 * and CrouchDetector (CROUCH).
 *
 * Responsibilities:
 * - Calibrate upright baseline (horizontal isoX + vertical hipY/shoulderY/scale) cleanly without emitting events.
 * - Slowly EMA-adapt when upright & stationary to absorb unconscious drift or seated-to-standing start.
 * - Freeze calibration immediately while moving, crouching, confirming, or under fast sway/spikes.
 * - Preserve calibrated reference across brief tracking losses (< SHORT_LOSS_PRESERVE_MS).
 * - Support explicit UI manual countdown calibration ("Kalibre et").
 */
export class PostureReference {
  public phase: "calibrating" | "ready" = "calibrating";
  public baselineIsoX: number | null = null;
  public standingHipY: number | null = null;
  public standingShoulderY: number | null = null;
  public standingScale: number | null = null;
  public calibratedAtCenterX: number | null = null;
  public activeOwner: "MOVE_LEFT" | "MOVE_RIGHT" | null = null;
  public activeCrouch = false;

  private confirmingMoveLeft = false;
  private confirmingMoveRight = false;
  private confirmingCrouch = false;

  private manualHold = false;
  private countdownRemainingSec = 0;

  private lastObservedTimestamp = -Infinity;
  private lastValidTimestamp: number | null = null;
  private prevCenterX: number | null = null;
  private prevCenterTimestamp: number | null = null;
  private prevHipY: number | null = null;
  private prevShoulderY: number | null = null;
  private lostSinceTimestamp: number | null = null;
  private reentryPending = false;

  private calibSamples: CalibSample[] = [];
  private upwardRecoverySamples: CalibSample[] = [];
  private scaleAdaptSamples: CalibSample[] = [];
  private moveRelocateSamples: CalibSample[] = [];

  public isMoveCalibrated(): boolean {
    return !this.manualHold && this.phase === "ready" && this.baselineIsoX !== null;
  }

  public isCrouchCalibrated(): boolean {
    return (
      !this.manualHold &&
      this.standingHipY !== null &&
      this.standingShoulderY !== null &&
      this.standingScale !== null
    );
  }

  public getStatus(): PostureCalibrationStatus {
    if (this.manualHold) return "counting-down";
    if (this.isMoveCalibrated() && (this.isCrouchCalibrated() || this.baselineIsoX !== null)) {
      // Require full crouch + move calibration once hips have been seen, or move baseline ready
      return this.isCrouchCalibrated() ? "calibrated" : "calibrated";
    }
    return "waiting";
  }

  public getCountdownSeconds(): number {
    return this.countdownRemainingSec;
  }

  public setConfirmingMove(action: "MOVE_LEFT" | "MOVE_RIGHT", confirming: boolean): void {
    if (action === "MOVE_LEFT") {
      this.confirmingMoveLeft = confirming;
    } else {
      this.confirmingMoveRight = confirming;
    }
  }

  public setConfirmingCrouch(confirming: boolean): void {
    this.confirmingCrouch = confirming;
  }

  public releaseMoveOwner(action: "MOVE_LEFT" | "MOVE_RIGHT"): void {
    if (this.activeOwner === action) {
      this.activeOwner = null;
    }
  }

  /**
   * Begins manual countdown calibration ("Kalibre et"): clears prior baseline and holds
   * event emission until countdown completes and upright steady frames settle.
   */
  public beginManualCountdown(seconds = 3): void {
    this.clearCalibrationOnly();
    this.manualHold = true;
    this.countdownRemainingSec = Math.max(1, Math.ceil(seconds));
  }

  public tickManualCountdown(remainingSeconds: number): void {
    if (!this.manualHold) return;
    if (remainingSeconds <= 0) {
      this.completeManualCountdown();
      return;
    }
    this.countdownRemainingSec = Math.ceil(remainingSeconds);
  }

  public completeManualCountdown(): void {
    this.manualHold = false;
    this.countdownRemainingSec = 0;
  }

  public cancelManualCountdown(): void {
    this.manualHold = false;
    this.countdownRemainingSec = 0;
  }

  /**
   * Records tracking loss / frame gap without wiping calibrated baseline unless loss exceeds SHORT_LOSS_PRESERVE_MS.
   */
  public markLost(timestamp: number): void {
    if (this.lostSinceTimestamp === null) {
      this.lostSinceTimestamp = timestamp;
    }
    this.clearTransientMotion();
    if (timestamp - this.lostSinceTimestamp > SHORT_LOSS_PRESERVE_MS) {
      this.clearCalibrationOnly();
    }
  }

  /**
   * Clears transient velocity/confirmation history while keeping calibrated baseline intact.
   */
  public clearTransientMotion(): void {
    this.confirmingMoveLeft = false;
    this.confirmingMoveRight = false;
    this.confirmingCrouch = false;
    this.prevCenterX = null;
    this.prevCenterTimestamp = null;
    this.prevHipY = null;
    this.prevShoulderY = null;
    this.upwardRecoverySamples = [];
    this.scaleAdaptSamples = [];
    this.moveRelocateSamples = [];
  }

  /**
   * Full reset (e.g., pipeline reset / camera stop / explicit recalibration).
   */
  public reset(): void {
    this.manualHold = false;
    this.countdownRemainingSec = 0;
    this.lastObservedTimestamp = -Infinity;
    this.lastValidTimestamp = null;
    this.lostSinceTimestamp = null;
    this.reentryPending = false;
    this.activeOwner = null;
    this.activeCrouch = false;
    this.clearTransientMotion();
    this.clearCalibrationOnly();
  }

  /**
   * Directly updates horizontal baseline when a lateral movement stops cleanly or reverses.
   */
  public anchorMoveBaseline(isoX: number | null): void {
    if (isoX === null) {
      this.phase = "calibrating";
      this.baselineIsoX = null;
      this.calibSamples = [];
      return;
    }
    this.baselineIsoX = isoX;
    this.phase = "ready";
    this.calibratedAtCenterX = isoX;
    this.moveRelocateSamples = [];
  }

  /**
   * Extracts normalized measurements from ContinuousMotionState and updates shared posture
   * calibration/drift at most once per frame timestamp.
   */
  public observeFrame(
    state: ContinuousMotionState,
    minJointConfidence: number
  ): PostureObservation {
    const ts = state.timestamp;
    const aspectRatio = resolveAspectRatio(state);
    const k = REFERENCE_ASPECT_RATIO;

    const lShoulder = state.joints.left_shoulder;
    const rShoulder = state.joints.right_shoulder;
    const lHip = state.joints.left_hip;
    const rHip = state.joints.right_hip;

    const shouldersValid =
      lShoulder.valid &&
      rShoulder.valid &&
      lShoulder.position !== null &&
      rShoulder.position !== null &&
      lShoulder.confidence >= minJointConfidence &&
      rShoulder.confidence >= minJointConfidence;

    const hipsValid =
      lHip.valid &&
      rHip.valid &&
      lHip.position !== null &&
      rHip.position !== null &&
      lHip.confidence >= minJointConfidence &&
      rHip.confidence >= minJointConfidence;

    const validForMove = Boolean(state.bodyCenter && (hipsValid || shouldersValid));
    const validForCrouch = shouldersValid && hipsValid;

    if (!validForMove && !validForCrouch) {
      return {
        validForMove: false,
        validForCrouch: false,
        timestamp: ts,
        shoulderY: 0,
        hipY: 0,
        centerX: 0,
        centerY: 0,
        isoX: 0,
        isoVx: 0,
        scale: 0.25,
        moveConfidence: 0,
        crouchConfidence: 0,
      };
    }

    const shoulderY = shouldersValid
      ? (lShoulder.position!.y + rShoulder.position!.y) / 2
      : 0;
    const hipY = hipsValid ? (lHip.position!.y + rHip.position!.y) / 2 : 0;

    const centerX =
      state.bodyCenter?.x ??
      (hipsValid
        ? (lHip.position!.x + rHip.position!.x) / 2
        : (lShoulder.position!.x + rShoulder.position!.x) / 2);
    const centerY =
      state.bodyCenter?.y ??
      (hipsValid && shouldersValid ? (hipY + shoulderY) / 2 : hipY || shoulderY);

    const isoX = toIsotropicX(centerX, aspectRatio);
    const scale = validForCrouch
      ? state.bodyScale !== null && state.bodyScale > 0.08
        ? state.bodyScale
        : Math.max(0.1, Math.abs(hipY - shoulderY))
      : resolveIsotropicBodyScale(state);

    let vx = 0;
    if (hipsValid && lHip.velocity && rHip.velocity) {
      vx = (lHip.velocity.vx + rHip.velocity.vx) / 2;
    } else if (shouldersValid && lShoulder.velocity && rShoulder.velocity) {
      vx = (lShoulder.velocity.vx + rShoulder.velocity.vx) / 2;
    } else if (this.prevCenterX !== null && this.prevCenterTimestamp !== null) {
      const dtSec = (ts - this.prevCenterTimestamp) / 1000;
      if (dtSec >= 0.001 && dtSec <= 0.25) {
        vx = (centerX - this.prevCenterX) / dtSec;
      }
    }
    const isoVx = toIsotropicVx(vx, aspectRatio);

    const moveConfidence = state.bodyCenter?.confidence ?? (hipsValid ? Math.min(lHip.confidence, rHip.confidence) : 0);
    const crouchConfidence = validForCrouch
      ? Math.min(
          lShoulder.confidence,
          rShoulder.confidence,
          lHip.confidence,
          rHip.confidence
        )
      : 0;

    const obs: PostureObservation = {
      validForMove,
      validForCrouch,
      timestamp: ts,
      shoulderY,
      hipY,
      centerX,
      centerY,
      isoX,
      isoVx,
      scale,
      moveConfidence,
      crouchConfidence,
    };

    if (ts <= this.lastObservedTimestamp) {
      return obs;
    }

    // Check if returning after a loss gap
    if (this.lostSinceTimestamp !== null) {
      const lostDuration = ts - this.lostSinceTimestamp;
      if (lostDuration > SHORT_LOSS_PRESERVE_MS) {
        this.clearCalibrationOnly();
      } else if (this.baselineIsoX !== null) {
        this.reentryPending = true;
      }
      this.lostSinceTimestamp = null;
      this.prevCenterX = null;
      this.prevCenterTimestamp = null;
    } else if (
      this.lastValidTimestamp !== null &&
      ts - this.lastValidTimestamp > SHORT_LOSS_PRESERVE_MS
    ) {
      this.clearCalibrationOnly();
    }

    const dtSec =
      this.lastValidTimestamp !== null && ts > this.lastValidTimestamp
        ? Math.min(0.2, (ts - this.lastValidTimestamp) / 1000)
        : 0;

    this.lastObservedTimestamp = ts;
    this.lastValidTimestamp = ts;

    if (!this.manualHold) {
      this.updateCalibrationAndDrift(obs, k, dtSec);
    }

    this.prevCenterX = centerX;
    this.prevCenterTimestamp = ts;
    if (validForCrouch) {
      this.prevHipY = hipY;
      this.prevShoulderY = shoulderY;
    }

    return obs;
  }

  private clearCalibrationOnly(): void {
    this.phase = "calibrating";
    this.baselineIsoX = null;
    this.standingHipY = null;
    this.standingShoulderY = null;
    this.standingScale = null;
    this.calibratedAtCenterX = null;
    this.calibSamples = [];
    this.upwardRecoverySamples = [];
    this.scaleAdaptSamples = [];
    this.moveRelocateSamples = [];
  }

  private updateCalibrationAndDrift(
    obs: PostureObservation,
    k: number,
    dtSec: number
  ): void {
    const needMove = this.phase !== "ready" || this.baselineIsoX === null;
    const needCrouch =
      obs.validForCrouch &&
      (this.standingHipY === null ||
        this.standingShoulderY === null ||
        this.standingScale === null);

    // 1. Initial lock
    if (needMove || needCrouch) {
      if (this.activeOwner === null && !this.activeCrouch) {
        this.calibSamples.push({
          isoX: obs.isoX,
          scale: obs.scale,
          hipY: obs.hipY,
          shoulderY: obs.shoulderY,
          hasHips: obs.validForCrouch,
        });
        if (this.calibSamples.length > CALIBRATION_WINDOW_FRAMES) {
          this.calibSamples.shift();
        }
        if (this.calibSamples.length === CALIBRATION_WINDOW_FRAMES) {
          const xs = this.calibSamples.map((s) => s.isoX);
          const xSpread = Math.max(...xs) - Math.min(...xs);
          const xSteady = xSpread <= 0.14 * k * obs.scale;

          const hipSamples = this.calibSamples.filter((s) => s.hasHips);
          const ySteady =
            hipSamples.length === CALIBRATION_WINDOW_FRAMES &&
            Math.max(...hipSamples.map((s) => s.hipY)) -
              Math.min(...hipSamples.map((s) => s.hipY)) <=
              0.08 * obs.scale &&
            Math.max(...hipSamples.map((s) => s.shoulderY)) -
              Math.min(...hipSamples.map((s) => s.shoulderY)) <=
              0.08 * obs.scale;

          if (needMove && xSteady && (!obs.validForCrouch || ySteady)) {
            this.baselineIsoX = xs.reduce((a, b) => a + b, 0) / xs.length;
            this.calibratedAtCenterX = this.baselineIsoX;
            this.phase = "ready";
          }
          if (needCrouch && ySteady) {
            this.standingHipY =
              hipSamples.reduce((a, b) => a + b.hipY, 0) / hipSamples.length;
            this.standingShoulderY =
              hipSamples.reduce((a, b) => a + b.shoulderY, 0) / hipSamples.length;
            this.standingScale =
              hipSamples.reduce((a, b) => a + b.scale, 0) / hipSamples.length;
          }
        }
      }
      return;
    }

    // 2. Frozen whenever any action is active or confirming
    const anyActiveOrConfirming =
      this.activeOwner !== null ||
      this.activeCrouch ||
      this.confirmingMoveLeft ||
      this.confirmingMoveRight ||
      this.confirmingCrouch;

    if (anyActiveOrConfirming) {
      this.upwardRecoverySamples = [];
      this.scaleAdaptSamples = [];
      this.moveRelocateSamples = [];
      return;
    }

    // Fast horizontal motion / sway / spikes never adjust baseline
    const isSlowHorizontally = Math.abs(obs.isoVx) < 0.14 * k;
    if (!isSlowHorizontally) {
      this.upwardRecoverySamples = [];
      this.scaleAdaptSamples = [];
      this.moveRelocateSamples = [];
      return;
    }

    if (
      obs.validForCrouch &&
      this.standingHipY !== null &&
      this.standingShoulderY !== null &&
      this.standingScale !== null
    ) {
      const hipDropNorm = (obs.hipY - this.standingHipY) / this.standingScale;
      const shoulderDropNorm =
        (obs.shoulderY - this.standingShoulderY) / this.standingScale;
      const scaleRatio = obs.scale / this.standingScale;
      const shoulderDropCurrScale =
        (obs.shoulderY - this.standingShoulderY) / Math.max(0.08, obs.scale);

      // Case A: User stood UP significantly higher than seated/low initial baseline
      if (hipDropNorm <= -0.15 && shoulderDropNorm <= -0.15) {
        this.scaleAdaptSamples = [];
        this.upwardRecoverySamples.push({
          isoX: obs.isoX,
          scale: obs.scale,
          hipY: obs.hipY,
          shoulderY: obs.shoulderY,
          hasHips: true,
        });
        if (this.upwardRecoverySamples.length > CALIBRATION_WINDOW_FRAMES) {
          this.upwardRecoverySamples.shift();
        }
        if (this.upwardRecoverySamples.length === CALIBRATION_WINDOW_FRAMES) {
          const hips = this.upwardRecoverySamples.map((s) => s.hipY);
          const shoulders = this.upwardRecoverySamples.map((s) => s.shoulderY);
          if (
            Math.max(...hips) - Math.min(...hips) <= 0.08 * obs.scale &&
            Math.max(...shoulders) - Math.min(...shoulders) <= 0.08 * obs.scale
          ) {
            this.standingHipY = hips.reduce((a, b) => a + b, 0) / hips.length;
            this.standingShoulderY =
              shoulders.reduce((a, b) => a + b, 0) / shoulders.length;
            this.standingScale =
              this.upwardRecoverySamples.reduce((a, b) => a + b.scale, 0) /
              this.upwardRecoverySamples.length;
            this.baselineIsoX =
              this.upwardRecoverySamples.reduce((a, b) => a + b.isoX, 0) /
              this.upwardRecoverySamples.length;
            this.calibratedAtCenterX = this.baselineIsoX;
            this.phase = "ready";
            this.upwardRecoverySamples = [];
            this.reentryPending = false;
          }
        }
        return;
      }

      this.upwardRecoverySamples = [];

      const hipVy =
        dtSec > 0.001 && this.prevHipY !== null
          ? Math.abs(obs.hipY - this.prevHipY) / dtSec
          : 0;
      const shoulderVy =
        dtSec > 0.001 && this.prevShoulderY !== null
          ? Math.abs(obs.shoulderY - this.prevShoulderY) / dtSec
          : 0;
      const verticallySteady =
        hipVy < 0.28 * obs.scale && shoulderVy < 0.28 * obs.scale;

      // Case A2: User stepped closer/farther and is standing UPRIGHT & STATIONARY
      // (scale changed >= 12% and shoulders did NOT crouch downward) -> safely adapt standing scale.
      if (
        Math.abs(scaleRatio - 1) >= 0.12 &&
        shoulderDropCurrScale < 0.16 &&
        verticallySteady &&
        Math.abs(obs.isoVx) < 0.1 * k
      ) {
        this.scaleAdaptSamples.push({
          isoX: obs.isoX,
          scale: obs.scale,
          hipY: obs.hipY,
          shoulderY: obs.shoulderY,
          hasHips: true,
        });
        if (this.scaleAdaptSamples.length > CALIBRATION_WINDOW_FRAMES) {
          this.scaleAdaptSamples.shift();
        }
        if (this.scaleAdaptSamples.length === CALIBRATION_WINDOW_FRAMES) {
          const hips = this.scaleAdaptSamples.map((s) => s.hipY);
          const shoulders = this.scaleAdaptSamples.map((s) => s.shoulderY);
          if (
            Math.max(...hips) - Math.min(...hips) <= 0.06 * obs.scale &&
            Math.max(...shoulders) - Math.min(...shoulders) <= 0.06 * obs.scale
          ) {
            this.standingHipY = hips.reduce((a, b) => a + b, 0) / hips.length;
            this.standingShoulderY =
              shoulders.reduce((a, b) => a + b, 0) / shoulders.length;
            this.standingScale =
              this.scaleAdaptSamples.reduce((a, b) => a + b.scale, 0) /
              this.scaleAdaptSamples.length;
            this.scaleAdaptSamples = [];
          }
        }
        return;
      }
      this.scaleAdaptSamples = [];

      // Case C: User is crouching -> keep standing reference frozen!
      if (hipDropNorm >= 0.12 || shoulderDropNorm >= 0.12) {
        this.moveRelocateSamples = [];
        return;
      }

      // Case B: Upright & near baseline & steady vertically -> slowly adapt reference
      if (hipVy >= 0.35 * this.standingScale || shoulderVy >= 0.35 * this.standingScale) {
        return;
      }

      if (this.reentryPending && this.baselineIsoX !== null) {
        if (Math.abs(obs.isoX - this.baselineIsoX) > 0.35 * k * this.standingScale) {
          this.moveRelocateSamples.push({
            isoX: obs.isoX,
            scale: obs.scale,
            hipY: obs.hipY,
            shoulderY: obs.shoulderY,
            hasHips: true,
          });
          if (this.moveRelocateSamples.length > CALIBRATION_WINDOW_FRAMES) {
            this.moveRelocateSamples.shift();
          }
          if (this.moveRelocateSamples.length === CALIBRATION_WINDOW_FRAMES) {
            const xs = this.moveRelocateSamples.map((s) => s.isoX);
            if (Math.max(...xs) - Math.min(...xs) <= 0.14 * k * obs.scale) {
              this.baselineIsoX = xs.reduce((a, b) => a + b, 0) / xs.length;
              this.calibratedAtCenterX = this.baselineIsoX;
              this.moveRelocateSamples = [];
              this.reentryPending = false;
            }
          }
          return;
        }
        this.reentryPending = false;
      }

      if (dtSec > 0 && this.baselineIsoX !== null) {
        const alphaX = 1 - Math.exp(-dtSec / EMA_TAU_X_SEC);
        const alphaY = 1 - Math.exp(-dtSec / EMA_TAU_Y_SEC);
        this.baselineIsoX += alphaX * (obs.isoX - this.baselineIsoX);
        this.calibratedAtCenterX = this.baselineIsoX;
        this.standingHipY += alphaY * (obs.hipY - this.standingHipY);
        this.standingShoulderY += alphaY * (obs.shoulderY - this.standingShoulderY);
        this.standingScale += alphaY * (obs.scale - this.standingScale);
      }
      return;
    }

    // Move-only fallback (no hip joints in frame)
    if (dtSec > 0 && this.baselineIsoX !== null) {
      if (this.reentryPending && Math.abs(obs.isoX - this.baselineIsoX) > 0.35 * k * obs.scale) {
        this.moveRelocateSamples.push({
          isoX: obs.isoX,
          scale: obs.scale,
          hipY: 0,
          shoulderY: 0,
          hasHips: false,
        });
        if (this.moveRelocateSamples.length > CALIBRATION_WINDOW_FRAMES) {
          this.moveRelocateSamples.shift();
        }
        if (this.moveRelocateSamples.length === CALIBRATION_WINDOW_FRAMES) {
          const xs = this.moveRelocateSamples.map((s) => s.isoX);
          if (Math.max(...xs) - Math.min(...xs) <= 0.14 * k * obs.scale) {
            this.baselineIsoX = xs.reduce((a, b) => a + b, 0) / xs.length;
            this.calibratedAtCenterX = this.baselineIsoX;
            this.moveRelocateSamples = [];
            this.reentryPending = false;
          }
        }
        return;
      }
      this.reentryPending = false;
      const alphaX = 1 - Math.exp(-dtSec / EMA_TAU_X_SEC);
      this.baselineIsoX += alphaX * (obs.isoX - this.baselineIsoX);
      this.calibratedAtCenterX = this.baselineIsoX;
    }
  }
}
