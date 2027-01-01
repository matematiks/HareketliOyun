import type { ContinuousMotionState } from "../human/MotionOutputAPI.ts";
import type { PoseLandmarkName } from "../human/PoseTypes.ts";
import {
  REFERENCE_ASPECT_RATIO,
  resolveAspectRatio,
  resolveIsotropicBodyScale,
  toIsotropicX,
} from "./IsotropicCoords.ts";
import type {
  ActionDetector,
  ActionDetectorContext,
  HandSide,
  MotionEvent,
  MotionEventEndReason,
} from "./MotionEventsAPI.ts";

interface ReachCandidate {
  side: Exclude<HandSide, "both">;
  confidence: number;
  magnitude: number;
  position: { x: number; y: number };
  dxShoulderNorm: number;
  cosAngle: number;
  notHorizontal: boolean;
}

const OPPOSITE_ARM_SUPPRESS_MS = 220;
const DOMINANCE_MARGIN = 0.25;
const REACH_CONFIRM_MS = 300;

/**
 * Coordinates REACH_LEFT and REACH_RIGHT per player so a stronger single-arm reach
 * suppresses weaker counter-arm balance spikes during extension and briefly after retracting,
 * without blocking symmetric simultaneous two-hand reaches or later opposite reaches.
 */
export class ReachCoordinationState {
  public activeAction: "REACH_LEFT" | "REACH_RIGHT" | null = null;
  public activeMagnitude = 0;
  public suppressedUntil: Record<"REACH_LEFT" | "REACH_RIGHT", number> = {
    REACH_LEFT: -Infinity,
    REACH_RIGHT: -Infinity,
  };
  private lastTs = -Infinity;
  private frameCandidates: Record<"REACH_LEFT" | "REACH_RIGHT", number> = {
    REACH_LEFT: 0,
    REACH_RIGHT: 0,
  };

  public recordFrameCandidate(
    ts: number,
    action: "REACH_LEFT" | "REACH_RIGHT",
    magnitude: number
  ): void {
    if (ts > this.lastTs) {
      this.lastTs = ts;
      this.frameCandidates = { REACH_LEFT: 0, REACH_RIGHT: 0 };
    }
    if (magnitude > this.frameCandidates[action]) {
      this.frameCandidates[action] = magnitude;
    }
  }

  public getSuppressionReason(
    ts: number,
    action: "REACH_LEFT" | "REACH_RIGHT",
    myMagnitude: number
  ): string | null {
    const opposite: "REACH_LEFT" | "REACH_RIGHT" =
      action === "REACH_LEFT" ? "REACH_RIGHT" : "REACH_LEFT";

    if (
      this.activeAction === opposite &&
      this.activeMagnitude - myMagnitude >= DOMINANCE_MARGIN
    ) {
      return "reach:opposite-active";
    }
    if (ts < this.suppressedUntil[action]) {
      return "reach:opposite-cooldown";
    }
    const oppFrameMag = this.frameCandidates[opposite];
    if (oppFrameMag - myMagnitude >= DOMINANCE_MARGIN) {
      return "reach:opposite-stronger";
    }
    return null;
  }

  public markEnded(
    ts: number,
    endedAction: "REACH_LEFT" | "REACH_RIGHT"
  ): void {
    if (this.activeAction === endedAction) {
      this.activeAction = null;
      this.activeMagnitude = 0;
    }
    const opposite: "REACH_LEFT" | "REACH_RIGHT" =
      endedAction === "REACH_LEFT" ? "REACH_RIGHT" : "REACH_LEFT";
    this.suppressedUntil[opposite] = ts + OPPOSITE_ARM_SUPPRESS_MS;
  }

  public reset(action?: "REACH_LEFT" | "REACH_RIGHT"): void {
    if (!action) {
      this.activeAction = null;
      this.activeMagnitude = 0;
      this.suppressedUntil = { REACH_LEFT: -Infinity, REACH_RIGHT: -Infinity };
      this.lastTs = -Infinity;
      this.frameCandidates = { REACH_LEFT: 0, REACH_RIGHT: 0 };
      return;
    }
    if (this.activeAction === action) {
      this.activeAction = null;
      this.activeMagnitude = 0;
    }
  }
}

function elbowCosine(
  shoulder: { x: number; y: number },
  elbow: { x: number; y: number },
  wrist: { x: number; y: number },
  aspectRatio: number
): number {
  const ux = (shoulder.x - elbow.x) * aspectRatio;
  const uy = shoulder.y - elbow.y;
  const vx = (wrist.x - elbow.x) * aspectRatio;
  const vy = wrist.y - elbow.y;
  const magU = Math.hypot(ux, uy);
  const magV = Math.hypot(vx, vy);
  if (magU < 1e-4 || magV < 1e-4) return 1;
  return (ux * vx + uy * vy) / (magU * magV);
}

/**
 * Parameterized lateral reach detector.
 * Screen-left (direction = -1) always triggers REACH_LEFT; screen-right (direction = +1) always triggers REACH_RIGHT,
 * regardless of coordinateSpace.mirrored. Validates shoulder-elbow-wrist extension geometry.
 */
export class LateralReachDetector implements ActionDetector {
  public readonly action: "REACH_LEFT" | "REACH_RIGHT";
  public readonly requiredJoints: readonly PoseLandmarkName[] = [
    "left_shoulder",
    "right_shoulder",
    "left_elbow",
    "right_elbow",
    "left_wrist",
    "right_wrist",
  ];

  private readonly direction: -1 | 1;
  private readonly sharedReach?: ReachCoordinationState;
  private active = false;
  private activeSide: Exclude<HandSide, "both"> | null = null;
  private confirmStartedAt: number | null = null;
  private lastValidAt: number | null = null;
  private cooldownUntil = -Infinity;
  private lastConfidence = 0;
  private lastPosition: { x: number; y: number } | undefined;

  constructor(
    action: "REACH_LEFT" | "REACH_RIGHT",
    direction: -1 | 1,
    sharedReach?: ReachCoordinationState
  ) {
    this.action = action;
    this.direction = direction;
    this.sharedReach = sharedReach;
  }

  public isActive(): boolean {
    return this.active;
  }

  public reset(): void {
    this.active = false;
    this.activeSide = null;
    this.confirmStartedAt = null;
    this.lastValidAt = null;
    this.cooldownUntil = -Infinity;
    this.lastConfidence = 0;
    this.lastPosition = undefined;
    this.sharedReach?.reset(this.action);
  }

  public forceEnd(
    timestamp: number,
    reason: MotionEventEndReason,
    context: ActionDetectorContext
  ): MotionEvent | null {
    if (!this.active) return null;
    const prevSide = this.activeSide ?? undefined;
    const conf = Math.max(0.4, this.lastConfidence);
    const pos = this.lastPosition;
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
    const ts = state.timestamp;
    const { minJointConfidence, occlusionGraceMs, cooldownMs } =
      context.thresholds;
    const scale = resolveIsotropicBodyScale(state);
    const aspectRatio = resolveAspectRatio(state);
    const centerX = state.bodyCenter?.x ?? null;

    const leftEval = this.evaluateArm(
      state,
      "left",
      "left_shoulder",
      "left_elbow",
      "left_wrist",
      centerX,
      scale,
      aspectRatio,
      minJointConfidence
    );
    const rightEval = this.evaluateArm(
      state,
      "right",
      "right_shoulder",
      "right_elbow",
      "right_wrist",
      centerX,
      scale,
      aspectRatio,
      minJointConfidence
    );

    const anyValidArm = leftEval.valid || rightEval.valid;
    if (!anyValidArm) {
      this.confirmStartedAt = null;
      if (this.active) {
        const missingMs =
          this.lastValidAt !== null ? ts - this.lastValidAt : occlusionGraceMs + 1;
        if (missingMs > occlusionGraceMs) {
          const prevSide = this.activeSide ?? undefined;
          const conf = this.lastConfidence;
          const pos = this.lastPosition;
          this.active = false;
          this.activeSide = null;
          this.cooldownUntil = ts + cooldownMs;
          this.sharedReach?.markEnded(ts, this.action);
          return [
            context.createEvent({
              action: this.action,
              phase: "ended",
              endReason: "lost",
              confidence: conf,
              timestamp: ts,
              side: prevSide,
              position: pos,
            }),
          ];
        }
      }
      return [];
    }

    this.lastValidAt = ts;

    if (!this.active) {
      const winner = this.pickBestCandidate(leftEval.enterCandidate, rightEval.enterCandidate);
      const bestRaw = this.pickBestCandidate(leftEval.rawCandidate, rightEval.rawCandidate);
      if (winner) {
        this.sharedReach?.recordFrameCandidate(ts, this.action, winner.magnitude);
      }
      const oppositeSuppress =
        winner && this.sharedReach
          ? this.sharedReach.getSuppressionReason(ts, this.action, winner.magnitude)
          : null;

      if (!winner || ts < this.cooldownUntil || oppositeSuppress !== null) {
        this.confirmStartedAt = null;
        if (context.onDiagnostic && bestRaw) {
          context.onDiagnostic({
            timestamp: ts,
            action: this.action,
            decision: oppositeSuppress ? "suppressed" : "rejected",
            rejectionReason:
              oppositeSuppress ??
              (winner && ts < this.cooldownUntil
                ? "reach:cooldown"
                : bestRaw.cosAngle > -0.5
                  ? "reach:elbow-angle"
                  : bestRaw.notHorizontal
                    ? "reach:not-horizontal"
                    : bestRaw.magnitude < 0.8 * REFERENCE_ASPECT_RATIO
                      ? "reach:low-center-dx"
                      : "reach:low-shoulder-dx"),
            scale: Number(scale.toFixed(4)),
            reachDxCenterNorm: Number(bestRaw.magnitude.toFixed(4)),
            reachDxShoulderNorm: Number(bestRaw.dxShoulderNorm.toFixed(4)),
            reachCosAngle: Number(bestRaw.cosAngle.toFixed(4)),
            side: bestRaw.side,
          });
        }
        return [];
      }
      if (this.confirmStartedAt === null) {
        this.confirmStartedAt = ts;
      }
      if (ts - this.confirmStartedAt >= REACH_CONFIRM_MS) {
        this.active = true;
        this.activeSide = winner.side;
        this.confirmStartedAt = null;
        this.lastConfidence = winner.confidence;
        this.lastPosition = winner.position;
        if (this.sharedReach) {
          this.sharedReach.activeAction = this.action;
          this.sharedReach.activeMagnitude = winner.magnitude;
        }
        context.onDiagnostic?.({
          timestamp: ts,
          action: this.action,
          decision: "started",
          scale: Number(scale.toFixed(4)),
          reachDxCenterNorm: Number(winner.magnitude.toFixed(4)),
          reachDxShoulderNorm: Number(winner.dxShoulderNorm.toFixed(4)),
          reachCosAngle: Number(winner.cosAngle.toFixed(4)),
          side: winner.side,
        });
        return [
          context.createEvent({
            action: this.action,
            phase: "started",
            confidence: winner.confidence,
            timestamp: ts,
            side: winner.side,
            magnitude: winner.magnitude,
            position: winner.position,
          }),
        ];
      }
      context.onDiagnostic?.({
        timestamp: ts,
        action: this.action,
        decision: "suppressed",
        rejectionReason: "reach:confirming",
        scale: Number(scale.toFixed(4)),
        reachDxCenterNorm: Number(winner.magnitude.toFixed(4)),
        reachDxShoulderNorm: Number(winner.dxShoulderNorm.toFixed(4)),
        reachCosAngle: Number(winner.cosAngle.toFixed(4)),
        side: winner.side,
      });
      return [];
    }

    // Active: check hysteresis hold condition
    const activeEval =
      this.activeSide === "left"
        ? leftEval.holdCandidate
        : this.activeSide === "right"
          ? rightEval.holdCandidate
          : this.pickBestCandidate(leftEval.holdCandidate, rightEval.holdCandidate);

    if (activeEval) {
      this.lastConfidence = activeEval.confidence;
      this.lastPosition = activeEval.position;
      if (this.sharedReach && this.sharedReach.activeAction === this.action) {
        this.sharedReach.activeMagnitude = activeEval.magnitude;
      }
      return [
        context.createEvent({
          action: this.action,
          phase: "ongoing",
          confidence: activeEval.confidence,
          timestamp: ts,
          side: activeEval.side,
          magnitude: activeEval.magnitude,
          position: activeEval.position,
        }),
      ];
    }

    const prevSide = this.activeSide ?? undefined;
    const conf = this.lastConfidence;
    const pos = this.lastPosition;
    this.active = false;
    this.activeSide = null;
    this.cooldownUntil = ts + cooldownMs;
    this.sharedReach?.markEnded(ts, this.action);
    return [
      context.createEvent({
        action: this.action,
        phase: "ended",
        endReason: "completed",
        confidence: conf,
        timestamp: ts,
        side: prevSide,
        position: pos,
      }),
    ];
  }

  private evaluateArm(
    state: ContinuousMotionState,
    side: Exclude<HandSide, "both">,
    shoulderName: PoseLandmarkName,
    elbowName: PoseLandmarkName,
    wristName: PoseLandmarkName,
    centerX: number | null,
    scale: number,
    aspectRatio: number,
    minJointConfidence: number
  ): {
    valid: boolean;
    enterCandidate: ReachCandidate | null;
    holdCandidate: ReachCandidate | null;
    rawCandidate: ReachCandidate | null;
  } {
    const s = state.joints[shoulderName];
    const e = state.joints[elbowName];
    const w = state.joints[wristName];

    if (
      !s.valid ||
      !e.valid ||
      !w.valid ||
      !s.position ||
      !e.position ||
      !w.position ||
      s.confidence < minJointConfidence ||
      e.confidence < minJointConfidence ||
      w.confidence < minJointConfidence
    ) {
      return {
        valid: false,
        enterCandidate: null,
        holdCandidate: null,
        rawCandidate: null,
      };
    }

    const anchorIsoX = toIsotropicX(centerX ?? s.position.x, aspectRatio);
    const sIsoX = toIsotropicX(s.position.x, aspectRatio);
    const eIsoX = toIsotropicX(e.position.x, aspectRatio);
    const wIsoX = toIsotropicX(w.position.x, aspectRatio);
    const dir = this.direction;

    const dxCenter = dir * (wIsoX - anchorIsoX);
    const dxShoulder = dir * (wIsoX - sIsoX);
    const dxElbowFromShoulder = dir * (eIsoX - sIsoX);
    const dxWristFromElbow = dir * (wIsoX - eIsoX);
    const cosAngle = elbowCosine(s.position, e.position, w.position, aspectRatio);
    const confidence = Math.min(s.confidence, e.confidence, w.confidence);
    const magnitude = dxCenter / scale;
    const position = { x: w.position.x, y: w.position.y };

    const aboveShoulderNorm = (s.position.y - w.position.y) / scale;
    const dyShoulder = Math.abs(w.position.y - s.position.y);
    const isHorizontalEnter =
      aboveShoulderNorm <= 0.22 && dyShoulder <= dxShoulder * 1.05;
    const isHorizontalHold =
      aboveShoulderNorm <= 0.35 && dyShoulder <= dxShoulder * 1.25;

    // Horizontal thresholds scaled by 4/3 (REFERENCE_ASPECT_RATIO) to preserve exact 4:3 behavior
    const k = REFERENCE_ASPECT_RATIO;
    const passesEnterGeometry =
      isHorizontalEnter &&
      cosAngle <= -0.5 &&
      dxElbowFromShoulder >= 0.1 * k * scale &&
      dxWristFromElbow >= 0.1 * k * scale &&
      dxCenter >= 0.8 * k * scale &&
      dxShoulder >= 0.48 * k * scale;

    const passesHoldGeometry =
      isHorizontalHold &&
      cosAngle <= -0.17 &&
      dxElbowFromShoulder >= 0.04 * k * scale &&
      dxWristFromElbow >= 0.04 * k * scale &&
      dxCenter > 0.55 * k * scale &&
      dxShoulder > 0.25 * k * scale;

    const candidate: ReachCandidate = {
      side,
      confidence,
      magnitude,
      position,
      dxShoulderNorm: dxShoulder / scale,
      cosAngle,
      notHorizontal: !isHorizontalEnter,
    };

    return {
      valid: true,
      enterCandidate: passesEnterGeometry ? candidate : null,
      holdCandidate: passesHoldGeometry ? candidate : null,
      rawCandidate: candidate,
    };
  }

  private pickBestCandidate(
    a: ReachCandidate | null,
    b: ReachCandidate | null
  ): ReachCandidate | null {
    if (a && b) return a.magnitude >= b.magnitude ? a : b;
    return a ?? b;
  }
}

export function createReachLeftDetector(
  sharedReach?: ReachCoordinationState
): LateralReachDetector {
  return new LateralReachDetector("REACH_LEFT", -1, sharedReach);
}

export function createReachRightDetector(
  sharedReach?: ReachCoordinationState
): LateralReachDetector {
  return new LateralReachDetector("REACH_RIGHT", 1, sharedReach);
}

export function createReachDetectorPair(): {
  left: LateralReachDetector;
  right: LateralReachDetector;
  sharedReach: ReachCoordinationState;
} {
  const sharedReach = new ReachCoordinationState();
  return {
    left: createReachLeftDetector(sharedReach),
    right: createReachRightDetector(sharedReach),
    sharedReach,
  };
}

export function createReachDetectorFactories(): [
  () => LateralReachDetector,
  () => LateralReachDetector,
] {
  let pending: ReachCoordinationState | null = null;
  let count = 0;
  const take = (): ReachCoordinationState => {
    if (!pending) {
      pending = new ReachCoordinationState();
      count = 0;
    }
    const ref = pending;
    count += 1;
    if (count >= 2) {
      pending = null;
    }
    return ref;
  };
  return [
    () => createReachLeftDetector(take()),
    () => createReachRightDetector(take()),
  ];
}
