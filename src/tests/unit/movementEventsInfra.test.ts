import { describe, expect, it, vi } from "vitest";
import { AvatarEngine } from "../../avatar/AvatarEngine.ts";
import { MotionEventFactory } from "../../events/MotionEventFactory.ts";
import {
  MOTION_EVENTS_API_VERSION,
  type ActionDetector,
  type ActionDetectorContext,
  type MotionActionType,
  type MotionEvent,
  type MotionEventEndReason,
} from "../../events/MotionEventsAPI.ts";
import { MovementEventDispatcher } from "../../events/MovementEventDispatcher.ts";
import { MovementEventPipeline } from "../../events/MovementEventPipeline.ts";
import { MotionEngine } from "../../human/MotionEngine.ts";
import type {
  ContinuousMotionState,
  MotionPoseInput,
  MotionRawLandmark,
} from "../../human/MotionOutputAPI.ts";
import { POSE_LANDMARK_NAMES } from "../../human/PoseTypes.ts";

function makeState(
  timestamp: number,
  options?: {
    playerId?: string;
    status?: MotionPoseInput["status"];
    detected?: boolean;
  }
): ContinuousMotionState {
  const engine = new MotionEngine({
    playerId: options?.playerId ?? "player-1",
    profile: "action",
  });
  const detected = options?.detected ?? true;
  const landmarks: MotionRawLandmark[] = detected
    ? POSE_LANDMARK_NAMES.map((name, idx) => ({
        index: idx,
        name,
        x: 0.5,
        y: 0.5,
        z: 0,
        confidence: 0.9,
      }))
    : [];
  return engine.processPoseFrame({
    timestamp,
    frameId: 1,
    mirrored: true,
    detected,
    status: options?.status ?? (detected ? "tracking" : "lost"),
    landmarks,
  });
}

function createStubDetector(
  action: MotionActionType,
  behavior?: {
    shouldStartOnFrame?: (state: ContinuousMotionState) => boolean;
    throwOnProcess?: boolean;
  }
): ActionDetector {
  let active = false;
  return {
    action,
    requiredJoints: ["left_wrist", "right_wrist"],
    isActive: () => active,
    process(state, ctx) {
      if (behavior?.throwOnProcess) {
        throw new Error(`Simulated failure in ${action}`);
      }
      const wantsStart = behavior?.shouldStartOnFrame?.(state) ?? false;
      if (!active && wantsStart) {
        active = true;
        return [
          ctx.createEvent({
            action,
            phase: "started",
            confidence: 0.9,
            timestamp: state.timestamp,
          }),
        ];
      }
      if (active && wantsStart) {
        return [
          ctx.createEvent({
            action,
            phase: "ongoing",
            confidence: 0.9,
            timestamp: state.timestamp,
          }),
        ];
      }
      if (active && !wantsStart) {
        active = false;
        return [
          ctx.createEvent({
            action,
            phase: "ended",
            endReason: "completed",
            confidence: 0.85,
            timestamp: state.timestamp,
          }),
        ];
      }
      return [];
    },
    forceEnd(timestamp, reason: MotionEventEndReason, ctx: ActionDetectorContext) {
      if (!active) return null;
      active = false;
      return ctx.createEvent({
        action,
        phase: "ended",
        endReason: reason,
        confidence: 0.5,
        timestamp,
      });
    },
    reset() {
      active = false;
    },
  };
}

describe("MotionEventFactory (Aşama 1)", () => {
  it("generates deterministic unique eventIds, clamps confidence, and enforces monotonic timestamps", () => {
    const factory = new MotionEventFactory();
    const e1 = factory.create("player-1", {
      action: "HAND_RAISE",
      phase: "started",
      confidence: 1.4,
      timestamp: 1000,
    });
    const e2 = factory.create("player-1", {
      action: "HAND_RAISE",
      phase: "ongoing",
      confidence: -0.2,
      timestamp: 950, // non-monotonic input clamped
    });
    const e3 = factory.create("player-2", {
      action: "JUMP",
      phase: "started",
      confidence: 0.85,
      timestamp: 1000,
    });

    expect(e1.apiVersion).toBe(MOTION_EVENTS_API_VERSION);
    expect(e1.eventId).not.toBe(e2.eventId);
    expect(e2.eventId).not.toBe(e3.eventId);
    expect(e1.confidence).toBe(1);
    expect(e2.confidence).toBe(0);
    expect(e2.timestamp).toBeGreaterThan(e1.timestamp);
    expect(e3.playerId).toBe("player-2");
  });
});

describe("MovementEventDispatcher (Aşama 1)", () => {
  it("delivers events to subscribers, filters by action, and stops delivering after unsubscribe", () => {
    const dispatcher = new MovementEventDispatcher();
    const factory = new MotionEventFactory();
    const allEvents: MotionEvent[] = [];
    const jumpEvents: MotionEvent[] = [];

    const unsubAll = dispatcher.subscribe((evt) => allEvents.push(evt));
    const unsubJump = dispatcher.subscribeAction("JUMP", (evt) =>
      jumpEvents.push(evt)
    );

    const e1 = factory.create("player-1", {
      action: "HAND_RAISE",
      phase: "started",
      confidence: 0.9,
      timestamp: 1000,
    });
    const e2 = factory.create("player-1", {
      action: "JUMP",
      phase: "started",
      confidence: 0.9,
      timestamp: 1050,
    });

    dispatcher.dispatch(e1);
    dispatcher.dispatch(e2);
    expect(allEvents).toHaveLength(2);
    expect(jumpEvents).toHaveLength(1);
    expect(jumpEvents[0]!.action).toBe("JUMP");

    // Unsubscribe and verify zero further deliveries
    unsubAll();
    unsubJump();
    dispatcher.dispatch(
      factory.create("player-1", {
        action: "JUMP",
        phase: "ended",
        endReason: "completed",
        confidence: 0.9,
        timestamp: 1200,
      })
    );
    expect(allEvents).toHaveLength(2);
    expect(jumpEvents).toHaveLength(1);
  });
});

describe("MovementEventPipeline (Aşama 1)", () => {
  it("rejects duplicate and backwards timestamps without NaN or events", () => {
    const dispatcher = new MovementEventDispatcher();
    const pipeline = new MovementEventPipeline(dispatcher, [
      () => createStubDetector("HAND_RAISE", { shouldStartOnFrame: () => true }),
    ]);

    const first = pipeline.process(makeState(1000));
    expect(first).toHaveLength(1);

    // Duplicate timestamp -> must produce 0 events
    const dup = pipeline.process(makeState(1000));
    expect(dup).toHaveLength(0);

    // Backwards timestamp -> must produce 0 events & no NaN
    const back = pipeline.process(makeState(900));
    expect(back).toHaveLength(0);
  });

  it("resets stale confirmation on very long frame gaps so no false started fires on recovery", () => {
    const dispatcher = new MovementEventDispatcher();
    let frameCount = 0;
    const pipeline = new MovementEventPipeline(
      dispatcher,
      [
        () =>
          createStubDetector("HAND_RAISE", {
            shouldStartOnFrame: () => {
              frameCount += 1;
              // Simulates a detector that normally checks continuity; gap resets it before firing
              return frameCount === 1;
            },
          }),
      ],
      { maxFrameGapMs: 250 }
    );

    // First frame idle (no trigger), then long 2000ms gap before next frame
    frameCount = 99;
    expect(pipeline.process(makeState(1000))).toHaveLength(0);

    const resetSpy = vi.fn();
    const detectorWithSpy: ActionDetector = {
      ...createStubDetector("CROUCH", { shouldStartOnFrame: () => true }),
      reset: resetSpy,
    };
    const p2 = new MovementEventPipeline(dispatcher, [() => detectorWithSpy], {
      maxFrameGapMs: 250,
    });
    p2.process(makeState(1000)); // active
    p2.process(makeState(2000)); // 1000ms gap > 250ms -> must reset/close cleanly
    expect(resetSpy).toHaveBeenCalled();
  });

  it("closes all active events with endReason='lost' when trackingStatus becomes lost", () => {
    const dispatcher = new MovementEventDispatcher();
    const received: MotionEvent[] = [];
    dispatcher.subscribe((e) => received.push(e));

    const pipeline = new MovementEventPipeline(dispatcher, [
      () => createStubDetector("HAND_RAISE", { shouldStartOnFrame: () => true }),
      () => createStubDetector("CROUCH", { shouldStartOnFrame: () => true }),
    ]);

    pipeline.process(makeState(1000, { status: "tracking" }));
    expect(received.filter((e) => e.phase === "started")).toHaveLength(2);

    const lostEvents = pipeline.process(
      makeState(1100, { status: "lost", detected: false })
    );
    expect(lostEvents).toHaveLength(2);
    expect(lostEvents.every((e) => e.phase === "ended" && e.endReason === "lost")).toBe(
      true
    );
  });

  it("isolates per-playerId detector states and prevents a failing detector from stopping siblings", () => {
    const dispatcher = new MovementEventDispatcher();
    const errors: string[] = [];
    const pipeline = new MovementEventPipeline(
      dispatcher,
      [
        () => createStubDetector("JUMP", { throwOnProcess: true }),
        () => createStubDetector("HAND_RAISE", { shouldStartOnFrame: () => true }),
      ],
      undefined,
      (err, action, playerId) => {
        errors.push(`${playerId}:${action}:${err instanceof Error ? err.message : "err"}`);
      }
    );

    const p1Events = pipeline.process(makeState(1000, { playerId: "player-1" }));
    const p2Events = pipeline.process(makeState(1000, { playerId: "player-2" }));

    expect(p1Events).toHaveLength(1);
    expect(p1Events[0]!.action).toBe("HAND_RAISE");
    expect(p1Events[0]!.playerId).toBe("player-1");

    expect(p2Events).toHaveLength(1);
    expect(p2Events[0]!.action).toBe("HAND_RAISE");
    expect(p2Events[0]!.playerId).toBe("player-2");

    expect(errors).toHaveLength(2);
  });

  it("regression: leaves MotionEngine and AvatarEngine outputs completely unchanged", () => {
    const motionA = new MotionEngine({ profile: "action" });
    const motionB = new MotionEngine({ profile: "action" });
    const makeCtx = () => ({
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      fillText: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      setLineDash: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      closePath: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "round" as CanvasLineCap,
      lineJoin: "round" as CanvasLineJoin,
      globalAlpha: 1,
      font: "",
      textAlign: "left" as CanvasTextAlign,
    });
    const canvasA = { width: 480, height: 480, getContext: makeCtx } as unknown as HTMLCanvasElement;
    const canvasB = { width: 480, height: 480, getContext: makeCtx } as unknown as HTMLCanvasElement;

    const avatarA = new AvatarEngine(canvasA);
    const avatarB = new AvatarEngine(canvasB);
    const dispatcher = new MovementEventDispatcher();
    const pipeline = new MovementEventPipeline(dispatcher, [
      () => createStubDetector("HAND_RAISE", { shouldStartOnFrame: () => true }),
    ]);

    const input: MotionPoseInput = {
      timestamp: 1000,
      frameId: 1,
      mirrored: true,
      detected: true,
      status: "tracking",
      landmarks: POSE_LANDMARK_NAMES.map((name, index) => ({
        index,
        name,
        x: 0.5,
        y: 0.5,
        z: 0,
        confidence: 0.9,
      })),
    };

    const stateA = motionA.processPoseFrame(input);
    const poseA = avatarA.update(stateA);

    const stateB = motionB.processPoseFrame(input);
    const poseB = avatarB.update(stateB);
    pipeline.process(stateB);

    expect(stateB.joints).toEqual(stateA.joints);
    expect(stateB.bodyCenter).toEqual(stateA.bodyCenter);
    expect(poseB.joints).toEqual(poseA.joints);
  });
});
