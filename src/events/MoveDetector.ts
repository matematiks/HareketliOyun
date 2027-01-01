import type { ContinuousMotionState } from "../human/MotionOutputAPI.ts";
import type { PoseLandmarkName } from "../human/PoseTypes.ts";
import {
  REFERENCE_ASPECT_RATIO,
  resolveAspectRatio,
  resolveIsotropicBodyScale,
  toIsotropicVx,
  toIsotropicX,
} from "./IsotropicCoords.ts";
import type {
  ActionDetector,
  ActionDetectorContext,
  ActionDetectorFactory,
  MotionEvent,
  MotionEventEndReason,
} from "./MotionEventsAPI.ts";

interface CalibrationSample {
  x: number;
  scale: number;
}

export interface MoveReferenceState {
  phase: "calibrating" | "ready";
  /** Calibrated horizontal reference in isotropic vertical-height-equivalent units */
  baselineIsoX: number | null;
  calibrationSamples: CalibrationSample[];
  activeOwner: "MOVE_LEFT" | "MOVE_RIGHT" | null;
  lastSampleTimestamp: number;
  prevCenterX: number | null;
  prevCenterTimestamp: number | null;
}

export function createMoveReferenceState(): MoveReferenceState {
  return {
    phase: "calibrating",
    baselineIsoX: null,
    calibrationSamples: [],
    activeOwner: null,
    lastSampleTimestamp: -Infinity,
    prevCenterX: null,
    prevCenterTimestamp: null,
  };
}

function extractCenterAndVelocityX(
  state: ContinuousMotionState,
  minJointConfidence: number,
  ref: MoveReferenceState
): { valid: boolean; centerX: number; vx: number; confidence: number; centerY: number } {
  const lHip = state.joints.left_hip;
  const rHip = state.joints.right_hip;
  const lShoulder = state.joints.left_shoulder;
  const rShoulder = state.joints.right_shoulder;

  const hipsValid =
    lHip.valid &&
    rHip.valid &&
    lHip.position !== null &&
    rHip.position !== null &&
    lHip.confidence >= minJointConfidence &&
    rHip.confidence >= minJointConfidence;

  const shouldersValid =
    lShoulder.valid &&
    rShoulder.valid &&
    lShoulder.position !== null &&
    rShoulder.position !== null &&
    lShoulder.confidence >= minJointConfidence &&
    rShoulder.confidence >= minJointConfidence;

  if (!state.bodyCenter || (!hipsValid && !shouldersValid)) {
    return { valid: false, centerX: 0, vx: 0, confidence: 0, centerY: 0 };
  }

  const centerX = state.bodyCenter.x;
  const centerY = state.bodyCenter.y;
  const confidence = state.bodyCenter.confidence;

  let vx = 0;
  if (hipsValid && lHip.velocity && rHip.velocity) {
    vx = (lHip.velocity.vx + rHip.velocity.vx) / 2;
  } else if (shouldersValid && lShoulder.velocity && rShoulder.velocity) {
    vx = (lShoulder.velocity.vx + rShoulder.velocity.vx) / 2;
  } else if (ref.prevCenterX !== null && ref.prevCenterTimestamp !== null) {
    const dtSec = (state.timestamp - ref.prevCenterTimestamp) / 1000;
    if (dtSec >= 0.001 && dtSec <= 0.25) {
      vx = (centerX - ref.prevCenterX) / dtSec;
    }
  }

  return { valid: true, centerX, vx, confidence, centerY };
}

const CALIBRATION_WINDOW_FRAMES = 4;

/**
 * Parameterized lateral body movement detector (MOVE_LEFT / MOVE_RIGHT).
 * Shares a calibrated MoveReferenceState per player so baselineCenterX is learned steadily,
 * frozen during motion, and safely recalibrated upon stopping, reversal, or tracking loss.
 */
export class LateralMoveDetector implements ActionDetector {
  public readonly action: "MOVE_LEFT" | "MOVE_RIGHT";
  public readonly requiredJoints: readonly PoseLandmarkName[] = [
    "left_hip",
    "right_hip",
    "left_shoulder",
    "right_shoulder",
  ];

  private readonly direction: -1 | 1;
  private readonly sharedRef: MoveReferenceState;

  private active = false;
  private confirmStartedAt: number | null = null;
  private stopStartedAt: number | null = null;
  private reverseStartedAt: number | null = null;
  private lastValidAt: number | null = null;
  private cooldownUntil = -Infinity;
  private lastConfidence = 0;
  private lastPosition: { x: number; y: number } | undefined;
  private peakIsoX: number | null = null;

  constructor(
    action: "MOVE_LEFT" | "MOVE_RIGHT",
    direction: -1 | 1,
    sharedRef?: MoveReferenceState
  ) {
    this.action = action;
    this.direction = direction;
    this.sharedRef = sharedRef ?? createMoveReferenceState();
  }

  public isActive(): boolean {
    return this.active;
  }

  public reset(): void {
    this.active = false;
    this.confirmStartedAt = null;
    this.stopStartedAt = null;
    this.reverseStartedAt = null;
    this.lastValidAt = null;
    this.cooldownUntil = -Infinity;
    this.lastConfidence = 0;
    this.lastPosition = undefined;
    this.peakIsoX = null;

    this.sharedRef.phase = "calibrating";
    this.sharedRef.baselineIsoX = null;
    this.sharedRef.calibrationSamples = [];
    if (this.sharedRef.activeOwner === this.action) {
      this.sharedRef.activeOwner = null;
    }
    this.sharedRef.prevCenterX = null;
    this.sharedRef.prevCenterTimestamp = null;
  }

  public forceEnd(
    timestamp: number,
    reason: MotionEventEndReason,
    context: ActionDetectorContext
  ): MotionEvent | null {
    if (!this.active) return null;
    const conf = Math.max(0.4, this.lastConfidence);
    const pos = this.lastPosition;
    this.reset();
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
    const scale = resolveIsotropicBodyScale(state);
    const aspectRatio = resolveAspectRatio(state);
    const sample = extractCenterAndVelocityX(state, minJointConfidence, this.sharedRef);
    const isoX = toIsotropicX(sample.centerX, aspectRatio);
    const isoVx = toIsotropicVx(sample.vx, aspectRatio);
    const k = REFERENCE_ASPECT_RATIO; // 4/3 preserves exact 4:3 thresholds in isotropic units

    if (!sample.valid) {
      this.confirmStartedAt = null;
      this.stopStartedAt = null;
      this.reverseStartedAt = null;
      if (this.active) {
        const missingMs =
          this.lastValidAt !== null ? ts - this.lastValidAt : occlusionGraceMs + 1;
        if (missingMs > occlusionGraceMs) {
          const conf = this.lastConfidence;
          const pos = this.lastPosition;
          this.active = false;
          this.sharedRef.activeOwner = null;
          this.cooldownUntil = ts + cooldownMs;
          this.recalibrateBaseline(null);
          return [
            context.createEvent({
              action: this.action,
              phase: "ended",
              endReason: "lost",
              confidence: conf,
              timestamp: ts,
              position: pos,
            }),
          ];
        }
      }
      return [];
    }

    this.lastValidAt = ts;
    this.lastConfidence = sample.confidence;
    this.lastPosition = { x: sample.centerX, y: sample.centerY };

    // Update shared calibration once per frame timestamp
    if (ts > this.sharedRef.lastSampleTimestamp) {
      this.sharedRef.lastSampleTimestamp = ts;
      this.sharedRef.prevCenterX = sample.centerX;
      this.sharedRef.prevCenterTimestamp = ts;

      if (
        this.sharedRef.phase === "calibrating" &&
        this.sharedRef.activeOwner === null
      ) {
        this.sharedRef.calibrationSamples.push({ x: isoX, scale });
        if (this.sharedRef.calibrationSamples.length > CALIBRATION_WINDOW_FRAMES) {
          this.sharedRef.calibrationSamples.shift();
        }
        if (this.sharedRef.calibrationSamples.length === CALIBRATION_WINDOW_FRAMES) {
          const xs = this.sharedRef.calibrationSamples.map((s) => s.x);
          const spread = Math.max(...xs) - Math.min(...xs);
          if (spread <= 0.14 * k * scale) {
            const meanX = xs.reduce((a, b) => a + b, 0) / xs.length;
            this.sharedRef.baselineIsoX = meanX;
            this.sharedRef.phase = "ready";
          }
        }
      }
    }

    // Never produce events while calibrating or when baseline is unset
    if (
      this.sharedRef.phase !== "ready" ||
      this.sharedRef.baselineIsoX === null
    ) {
      this.confirmStartedAt = null;
      return [];
    }

    const dir = this.direction;
    const dxNorm = (isoX - this.sharedRef.baselineIsoX) / scale;
    const signedDx = dir * dxNorm;
    const signedVx = dir * isoVx;

    if (!this.active) {
      // Mutual exclusion: another direction owns active state
      if (this.sharedRef.activeOwner !== null || ts < this.cooldownUntil) {
        this.confirmStartedAt = null;
        return [];
      }

      // 0.42 * (4/3) = 0.56 torso scale; 0.22 * (4/3) = 0.2933 isotropic units/s
      const passesEnter = signedDx >= 0.42 * k && signedVx >= 0.22 * k;
      if (passesEnter) {
        if (this.confirmStartedAt === null) {
          this.confirmStartedAt = ts;
        }
        if (ts - this.confirmStartedAt >= minConfirmMs) {
          this.active = true;
          this.sharedRef.activeOwner = this.action;
          this.confirmStartedAt = null;
          this.stopStartedAt = null;
          this.reverseStartedAt = null;
          this.peakIsoX = isoX;
          return [
            context.createEvent({
              action: this.action,
              phase: "started",
              confidence: sample.confidence,
              timestamp: ts,
              magnitude: Number(signedDx.toFixed(4)),
              position: { x: sample.centerX, y: sample.centerY },
            }),
          ];
        }
      } else {
        this.confirmStartedAt = null;
      }
      return [];
    }

    // Track peak displacement along direction during active move
    if (
      this.peakIsoX === null ||
      dir * (isoX - this.peakIsoX) > 0
    ) {
      this.peakIsoX = isoX;
    }

    // Check reversal mid-movement
    if (signedVx <= -0.22 * k) {
      if (this.reverseStartedAt === null) {
        this.reverseStartedAt = ts;
      }
      if (ts - this.reverseStartedAt >= 45) {
        const turnaroundIsoX = this.peakIsoX ?? isoX;
        this.finishMove(ts, cooldownMs);
        // Set turnaround point immediately as new baseline so opposite move detects cleanly
        this.sharedRef.baselineIsoX = turnaroundIsoX;
        this.sharedRef.phase = "ready";
        this.sharedRef.calibrationSamples = [];
        return [
          context.createEvent({
            action: this.action,
            phase: "ended",
            endReason: "completed",
            confidence: sample.confidence,
            timestamp: ts,
            position: { x: sample.centerX, y: sample.centerY },
          }),
        ];
      }
    } else {
      this.reverseStartedAt = null;
    }

    // Check stopping at new position (speed settles near 0)
    if (Math.abs(isoVx) < 0.12 * k) {
      if (this.stopStartedAt === null) {
        this.stopStartedAt = ts;
      }
      if (ts - this.stopStartedAt >= 110) {
        this.finishMove(ts, cooldownMs);
        this.recalibrateBaseline(isoX, scale);
        return [
          context.createEvent({
            action: this.action,
            phase: "ended",
            endReason: "completed",
            confidence: sample.confidence,
            timestamp: ts,
            position: { x: sample.centerX, y: sample.centerY },
          }),
        ];
      }
    } else {
      this.stopStartedAt = null;
    }

    // Check hysteresis retreat back to baseline
    if (signedDx <= 0.18 * k && signedVx <= 0.05 * k) {
      this.finishMove(ts, cooldownMs);
      this.recalibrateBaseline(isoX, scale);
      return [
        context.createEvent({
          action: this.action,
          phase: "ended",
          endReason: "completed",
          confidence: sample.confidence,
          timestamp: ts,
          position: { x: sample.centerX, y: sample.centerY },
        }),
      ];
    }

    return [
      context.createEvent({
        action: this.action,
        phase: "ongoing",
        confidence: sample.confidence,
        timestamp: ts,
        magnitude: Number(Math.max(0, signedDx).toFixed(4)),
        position: { x: sample.centerX, y: sample.centerY },
      }),
    ];
  }

  private finishMove(ts: number, cooldownMs: number): void {
    this.active = false;
    this.sharedRef.activeOwner = null;
    this.stopStartedAt = null;
    this.reverseStartedAt = null;
    this.peakIsoX = null;
    this.cooldownUntil = ts + cooldownMs;
  }

  private recalibrateBaseline(settledIsoX: number | null, scale = 0.25): void {
    if (settledIsoX === null) {
      this.sharedRef.phase = "calibrating";
      this.sharedRef.baselineIsoX = null;
      this.sharedRef.calibrationSamples = [];
      return;
    }
    this.sharedRef.phase = "calibrating";
    this.sharedRef.baselineIsoX = null;
    // Seed 2 steady samples from current settled position so 2 more steady frames lock cleanly
    this.sharedRef.calibrationSamples = [
      { x: settledIsoX, scale },
      { x: settledIsoX, scale },
    ];
  }
}

export function createMoveLeftDetector(
  sharedRef?: MoveReferenceState
): LateralMoveDetector {
  return new LateralMoveDetector("MOVE_LEFT", -1, sharedRef);
}

export function createMoveRightDetector(
  sharedRef?: MoveReferenceState
): LateralMoveDetector {
  return new LateralMoveDetector("MOVE_RIGHT", 1, sharedRef);
}

export function createMoveDetectorPair(): {
  left: LateralMoveDetector;
  right: LateralMoveDetector;
  sharedRef: MoveReferenceState;
} {
  const sharedRef = createMoveReferenceState();
  return {
    left: createMoveLeftDetector(sharedRef),
    right: createMoveRightDetector(sharedRef),
    sharedRef,
  };
}

/**
 * Returns ActionDetectorFactories scoped to a per-pipeline shared reference,
 * preserving playerId isolation across multiple players.
 */
export function createMoveDetectorFactories(): [
  ActionDetectorFactory,
  ActionDetectorFactory,
] {
  const refsByOrder: MoveReferenceState[] = [];
  let leftIndex = 0;
  let rightIndex = 0;

  return [
    () => {
      const ref = refsByOrder[leftIndex] ?? createMoveReferenceState();
      refsByOrder[leftIndex] = ref;
      leftIndex += 1;
      return createMoveLeftDetector(ref);
    },
    () => {
      const ref = refsByOrder[rightIndex] ?? createMoveReferenceState();
      refsByOrder[rightIndex] = ref;
      rightIndex += 1;
      return createMoveRightDetector(ref);
    },
  ];
}
