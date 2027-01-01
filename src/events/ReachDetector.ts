import type { ContinuousMotionState } from "../human/MotionOutputAPI.ts";
import type { PoseLandmarkName } from "../human/PoseTypes.ts";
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
}

function resolveScale(state: ContinuousMotionState): number {
  if (state.bodyScale !== null && state.bodyScale > 0.08) {
    return state.bodyScale;
  }
  const ls = state.joints.left_shoulder;
  const rs = state.joints.right_shoulder;
  if (ls.valid && rs.valid && ls.position && rs.position) {
    const sw = Math.hypot(ls.position.x - rs.position.x, ls.position.y - rs.position.y);
    if (sw > 0.06) return sw * 1.15;
  }
  return 0.25;
}

function elbowCosine(
  shoulder: { x: number; y: number },
  elbow: { x: number; y: number },
  wrist: { x: number; y: number }
): number {
  const ux = shoulder.x - elbow.x;
  const uy = shoulder.y - elbow.y;
  const vx = wrist.x - elbow.x;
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
  private active = false;
  private activeSide: Exclude<HandSide, "both"> | null = null;
  private confirmStartedAt: number | null = null;
  private lastValidAt: number | null = null;
  private cooldownUntil = -Infinity;
  private lastConfidence = 0;
  private lastPosition: { x: number; y: number } | undefined;

  constructor(action: "REACH_LEFT" | "REACH_RIGHT", direction: -1 | 1) {
    this.action = action;
    this.direction = direction;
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
    const { minJointConfidence, minConfirmMs, occlusionGraceMs, cooldownMs } =
      context.thresholds;
    const scale = resolveScale(state);
    const centerX = state.bodyCenter?.x ?? null;

    const leftEval = this.evaluateArm(
      state,
      "left",
      "left_shoulder",
      "left_elbow",
      "left_wrist",
      centerX,
      scale,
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
      if (!winner || ts < this.cooldownUntil) {
        this.confirmStartedAt = null;
        return [];
      }
      if (this.confirmStartedAt === null) {
        this.confirmStartedAt = ts;
      }
      if (ts - this.confirmStartedAt >= minConfirmMs) {
        this.active = true;
        this.activeSide = winner.side;
        this.confirmStartedAt = null;
        this.lastConfidence = winner.confidence;
        this.lastPosition = winner.position;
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
    minJointConfidence: number
  ): {
    valid: boolean;
    enterCandidate: ReachCandidate | null;
    holdCandidate: ReachCandidate | null;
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
      return { valid: false, enterCandidate: null, holdCandidate: null };
    }

    const anchorX = centerX ?? s.position.x;
    const dir = this.direction;
    const dxCenter = dir * (w.position.x - anchorX);
    const dxShoulder = dir * (w.position.x - s.position.x);
    const dxElbowFromShoulder = dir * (e.position.x - s.position.x);
    const dxWristFromElbow = dir * (w.position.x - e.position.x);
    const cosAngle = elbowCosine(s.position, e.position, w.position);
    const confidence = Math.min(s.confidence, e.confidence, w.confidence);
    const magnitude = dxCenter / scale;
    const position = { x: w.position.x, y: w.position.y };

    const passesEnterGeometry =
      cosAngle <= -0.5 &&
      dxElbowFromShoulder >= 0.1 * scale &&
      dxWristFromElbow >= 0.1 * scale &&
      dxCenter >= 0.95 * scale &&
      dxShoulder >= 0.55 * scale;

    const passesHoldGeometry =
      cosAngle <= -0.17 &&
      dxElbowFromShoulder >= 0.04 * scale &&
      dxWristFromElbow >= 0.04 * scale &&
      dxCenter > 0.65 * scale &&
      dxShoulder > 0.25 * scale;

    const candidate: ReachCandidate = { side, confidence, magnitude, position };

    return {
      valid: true,
      enterCandidate: passesEnterGeometry ? candidate : null,
      holdCandidate: passesHoldGeometry ? candidate : null,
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

export function createReachLeftDetector(): LateralReachDetector {
  return new LateralReachDetector("REACH_LEFT", -1);
}

export function createReachRightDetector(): LateralReachDetector {
  return new LateralReachDetector("REACH_RIGHT", 1);
}
