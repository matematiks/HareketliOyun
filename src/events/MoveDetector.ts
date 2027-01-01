import type { ContinuousMotionState } from "../human/MotionOutputAPI.ts";
import type { PoseLandmarkName } from "../human/PoseTypes.ts";
import { REFERENCE_ASPECT_RATIO } from "./IsotropicCoords.ts";
import type {
  ActionDetector,
  ActionDetectorContext,
  ActionDetectorFactory,
  MotionEvent,
  MotionEventEndReason,
} from "./MotionEventsAPI.ts";
import { PostureReference } from "./PostureReference.ts";

export type MoveReferenceState = PostureReference;

export function createMoveReferenceState(): PostureReference {
  return new PostureReference();
}

/**
 * Parameterized lateral body movement detector (MOVE_LEFT / MOVE_RIGHT).
 * Shares a calibrated PostureReference per player with MOVE sibling and CROUCH so
 * baselineIsoX is learned steadily, slowly adapted while upright & still, frozen during
 * motion/crouch, and preserved across brief tracking losses.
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
  private readonly sharedRef: PostureReference;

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
    sharedRef?: PostureReference
  ) {
    this.action = action;
    this.direction = direction;
    this.sharedRef = sharedRef ?? new PostureReference();
  }

  public isActive(): boolean {
    return this.active;
  }

  /**
   * Resets transient action state without discarding the shared posture reference
   * (so brief tracking losses preserve calibration; full resets clear PostureReference explicitly).
   */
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
    this.sharedRef.setConfirmingMove(this.action, false);
    this.sharedRef.releaseMoveOwner(this.action);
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
    const k = REFERENCE_ASPECT_RATIO;
    const obs = this.sharedRef.observeFrame(state, minJointConfidence);

    if (!obs.validForMove) {
      this.confirmStartedAt = null;
      this.sharedRef.setConfirmingMove(this.action, false);
      this.stopStartedAt = null;
      this.reverseStartedAt = null;
      if (state.trackingStatus === "lost") {
        this.sharedRef.markLost(ts);
      }
      if (this.active) {
        const missingMs =
          this.lastValidAt !== null ? ts - this.lastValidAt : occlusionGraceMs + 1;
        if (missingMs > occlusionGraceMs) {
          const conf = this.lastConfidence;
          const pos = this.lastPosition;
          this.active = false;
          this.sharedRef.releaseMoveOwner(this.action);
          this.cooldownUntil = ts + cooldownMs;
          this.sharedRef.markLost(ts);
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
    this.lastConfidence = obs.moveConfidence;
    this.lastPosition = { x: obs.centerX, y: obs.centerY };

    if (!this.sharedRef.isMoveCalibrated()) {
      this.confirmStartedAt = null;
      this.sharedRef.setConfirmingMove(this.action, false);
      context.onDiagnostic?.({
        timestamp: ts,
        action: this.action,
        decision: "calibrating",
        rejectionReason: "move:uncalibrated",
        scale: Number(obs.scale.toFixed(4)),
      });
      return [];
    }

    const dir = this.direction;
    const dxNorm = (obs.isoX - this.sharedRef.baselineIsoX!) / obs.scale;
    const signedDx = dir * dxNorm;
    const signedVx = dir * obs.isoVx;

    if (!this.active) {
      if (this.sharedRef.activeOwner !== null || ts < this.cooldownUntil) {
        this.confirmStartedAt = null;
        this.sharedRef.setConfirmingMove(this.action, false);
        context.onDiagnostic?.({
          timestamp: ts,
          action: this.action,
          decision: "rejected",
          rejectionReason:
            this.sharedRef.activeOwner !== null
              ? "move:other-owner-active"
              : "move:cooldown",
          signedDx: Number(signedDx.toFixed(4)),
          signedVx: Number(signedVx.toFixed(4)),
          scale: Number(obs.scale.toFixed(4)),
        });
        return [];
      }

      const hasDisplacement = signedDx >= 0.42 * k;
      const passesEnter =
        this.confirmStartedAt === null
          ? hasDisplacement && signedVx >= 0.22 * k
          : hasDisplacement && signedVx >= -0.05 * k;
      if (passesEnter) {
        this.sharedRef.setConfirmingMove(this.action, true);
        if (this.confirmStartedAt === null) {
          this.confirmStartedAt = ts;
        }
        if (ts - this.confirmStartedAt >= minConfirmMs) {
          this.active = true;
          this.sharedRef.activeOwner = this.action;
          this.sharedRef.setConfirmingMove(this.action, false);
          this.confirmStartedAt = null;
          this.stopStartedAt = null;
          this.reverseStartedAt = null;
          this.peakIsoX = obs.isoX;
          context.onDiagnostic?.({
            timestamp: ts,
            action: this.action,
            decision: "started",
            signedDx: Number(signedDx.toFixed(4)),
            signedVx: Number(signedVx.toFixed(4)),
            scale: Number(obs.scale.toFixed(4)),
          });
          return [
            context.createEvent({
              action: this.action,
              phase: "started",
              confidence: obs.moveConfidence,
              timestamp: ts,
              magnitude: Number(signedDx.toFixed(4)),
              position: { x: obs.centerX, y: obs.centerY },
            }),
          ];
        }
        context.onDiagnostic?.({
          timestamp: ts,
          action: this.action,
          decision: "suppressed",
          rejectionReason: "move:confirming",
          signedDx: Number(signedDx.toFixed(4)),
          signedVx: Number(signedVx.toFixed(4)),
          scale: Number(obs.scale.toFixed(4)),
        });
      } else {
        this.confirmStartedAt = null;
        this.sharedRef.setConfirmingMove(this.action, false);
        context.onDiagnostic?.({
          timestamp: ts,
          action: this.action,
          decision: "rejected",
          rejectionReason:
            signedDx >= 0.42 * k ? "move:low-vx" : "move:low-dx",
          signedDx: Number(signedDx.toFixed(4)),
          signedVx: Number(signedVx.toFixed(4)),
          scale: Number(obs.scale.toFixed(4)),
        });
      }
      return [];
    }

    if (
      this.peakIsoX === null ||
      dir * (obs.isoX - this.peakIsoX) > 0
    ) {
      this.peakIsoX = obs.isoX;
    }

    // Check reversal mid-movement
    if (signedVx <= -0.22 * k) {
      if (this.reverseStartedAt === null) {
        this.reverseStartedAt = ts;
      }
      if (ts - this.reverseStartedAt >= 45) {
        const turnaroundIsoX = this.peakIsoX ?? obs.isoX;
        this.finishMove(ts, cooldownMs);
        this.sharedRef.anchorMoveBaseline(turnaroundIsoX);
        context.onDiagnostic?.({
          timestamp: ts,
          action: this.action,
          decision: "ended",
          rejectionReason: "ended:reversal",
          signedDx: Number(signedDx.toFixed(4)),
          signedVx: Number(signedVx.toFixed(4)),
          scale: Number(obs.scale.toFixed(4)),
        });
        return [
          context.createEvent({
            action: this.action,
            phase: "ended",
            endReason: "completed",
            confidence: obs.moveConfidence,
            timestamp: ts,
            position: { x: obs.centerX, y: obs.centerY },
          }),
        ];
      }
    } else {
      this.reverseStartedAt = null;
    }

    // Check stopping at new position
    if (Math.abs(obs.isoVx) < 0.12 * k) {
      if (this.stopStartedAt === null) {
        this.stopStartedAt = ts;
      }
      if (ts - this.stopStartedAt >= 110) {
        this.finishMove(ts, cooldownMs);
        this.sharedRef.anchorMoveBaseline(obs.isoX);
        context.onDiagnostic?.({
          timestamp: ts,
          action: this.action,
          decision: "ended",
          rejectionReason: "ended:stopped",
          signedDx: Number(signedDx.toFixed(4)),
          signedVx: Number(signedVx.toFixed(4)),
          scale: Number(obs.scale.toFixed(4)),
        });
        return [
          context.createEvent({
            action: this.action,
            phase: "ended",
            endReason: "completed",
            confidence: obs.moveConfidence,
            timestamp: ts,
            position: { x: obs.centerX, y: obs.centerY },
          }),
        ];
      }
    } else {
      this.stopStartedAt = null;
    }

    // Check hysteresis retreat back to baseline
    if (signedDx <= 0.18 * k && signedVx <= 0.05 * k) {
      this.finishMove(ts, cooldownMs);
      this.sharedRef.anchorMoveBaseline(obs.isoX);
      context.onDiagnostic?.({
        timestamp: ts,
        action: this.action,
        decision: "ended",
        rejectionReason: "ended:retreated",
        signedDx: Number(signedDx.toFixed(4)),
        signedVx: Number(signedVx.toFixed(4)),
        scale: Number(obs.scale.toFixed(4)),
      });
      return [
        context.createEvent({
          action: this.action,
          phase: "ended",
          endReason: "completed",
          confidence: obs.moveConfidence,
          timestamp: ts,
          position: { x: obs.centerX, y: obs.centerY },
        }),
      ];
    }

    return [
      context.createEvent({
        action: this.action,
        phase: "ongoing",
        confidence: obs.moveConfidence,
        timestamp: ts,
        magnitude: Number(Math.max(0, signedDx).toFixed(4)),
        position: { x: obs.centerX, y: obs.centerY },
      }),
    ];
  }

  private finishMove(ts: number, cooldownMs: number): void {
    this.active = false;
    this.sharedRef.releaseMoveOwner(this.action);
    this.stopStartedAt = null;
    this.reverseStartedAt = null;
    this.peakIsoX = null;
    this.cooldownUntil = ts + cooldownMs;
  }
}

export function createMoveLeftDetector(
  sharedRef?: PostureReference
): LateralMoveDetector {
  return new LateralMoveDetector("MOVE_LEFT", -1, sharedRef);
}

export function createMoveRightDetector(
  sharedRef?: PostureReference
): LateralMoveDetector {
  return new LateralMoveDetector("MOVE_RIGHT", 1, sharedRef);
}

export function createMoveDetectorPair(): {
  left: LateralMoveDetector;
  right: LateralMoveDetector;
  sharedRef: PostureReference;
} {
  const sharedRef = new PostureReference();
  return {
    left: createMoveLeftDetector(sharedRef),
    right: createMoveRightDetector(sharedRef),
    sharedRef,
  };
}

/**
 * Returns ActionDetectorFactories with zero unbounded closure arrays (fixes pipeline reset leak).
 * When invoked inside MovementEventPipeline, the per-player PostureReference is injected directly.
 * When invoked standalone outside a pipeline, each left/right pair shares a fresh PostureReference cleanly.
 */
export function createMoveDetectorFactories(): [
  ActionDetectorFactory,
  ActionDetectorFactory,
] {
  let pendingRef: PostureReference | null = null;
  let assignedCount = 0;

  const takeRef = (provided?: PostureReference): PostureReference => {
    if (provided) return provided;
    if (!pendingRef) {
      pendingRef = new PostureReference();
      assignedCount = 0;
    }
    const ref = pendingRef;
    assignedCount += 1;
    if (assignedCount >= 2) {
      pendingRef = null;
    }
    return ref;
  };

  return [
    (_thresholds, postureRef) => createMoveLeftDetector(takeRef(postureRef)),
    (_thresholds, postureRef) => createMoveRightDetector(takeRef(postureRef)),
  ];
}
