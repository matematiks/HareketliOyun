import { describe, expect, it } from "vitest";
import { HandRaiseDetector } from "../../events/HandRaiseDetector.ts";
import type { MotionEvent } from "../../events/MotionEventsAPI.ts";
import { MovementEventDispatcher } from "../../events/MovementEventDispatcher.ts";
import { MovementEventPipeline } from "../../events/MovementEventPipeline.ts";
import {
  createReachLeftDetector,
  createReachRightDetector,
} from "../../events/ReachDetector.ts";
import { MotionEngine } from "../../human/MotionEngine.ts";
import type { MotionPoseInput, MotionRawLandmark } from "../../human/MotionOutputAPI.ts";
import { POSE_LANDMARK_NAMES } from "../../human/PoseTypes.ts";

function buildHandPoseInput(
  timestamp: number,
  options?: {
    playerId?: string;
    mirrored?: boolean;
    leftWrist?: { x: number; y: number; conf?: number };
    leftElbow?: { x: number; y: number; conf?: number };
    rightWrist?: { x: number; y: number; conf?: number };
    rightElbow?: { x: number; y: number; conf?: number };
  }
): MotionPoseInput {
  const mirrored = options?.mirrored ?? true;
  const landmarks: MotionRawLandmark[] = POSE_LANDMARK_NAMES.map((name, idx) => {
    const base: MotionRawLandmark = {
      index: idx,
      name,
      x: 0.5,
      y: 0.5,
      z: 0,
      confidence: 0.92,
    };
    if (idx === 11) {
      base.x = 0.4;
      base.y = 0.4;
    } else if (idx === 12) {
      base.x = 0.6;
      base.y = 0.4;
    } else if (idx === 13) {
      base.x = options?.leftElbow?.x ?? 0.36;
      base.y = options?.leftElbow?.y ?? 0.52;
      base.confidence = options?.leftElbow?.conf ?? 0.92;
    } else if (idx === 14) {
      base.x = options?.rightElbow?.x ?? 0.64;
      base.y = options?.rightElbow?.y ?? 0.52;
      base.confidence = options?.rightElbow?.conf ?? 0.92;
    } else if (idx === 15) {
      base.x = options?.leftWrist?.x ?? 0.37;
      base.y = options?.leftWrist?.y ?? 0.6;
      base.confidence = options?.leftWrist?.conf ?? 0.92;
    } else if (idx === 16) {
      base.x = options?.rightWrist?.x ?? 0.63;
      base.y = options?.rightWrist?.y ?? 0.6;
      base.confidence = options?.rightWrist?.conf ?? 0.92;
    } else if (idx === 23) {
      base.x = 0.44;
      base.y = 0.65;
    } else if (idx === 24) {
      base.x = 0.56;
      base.y = 0.65;
    }
    return base;
  });

  return {
    timestamp,
    frameId: 1,
    mirrored,
    detected: true,
    status: "tracking",
    landmarks,
  };
}

function createFullHandPipeline() {
  const dispatcher = new MovementEventDispatcher();
  const pipeline = new MovementEventPipeline(dispatcher, [
    () => new HandRaiseDetector(),
    () => createReachLeftDetector(),
    () => createReachRightDetector(),
  ]);
  return { dispatcher, pipeline };
}

describe("Aşama 2 Integration: Hand Events Pipeline & Dispatcher", () => {
  it("handles duplicate, backwards, and long-gap timestamps and low confidence safely", () => {
    const { dispatcher, pipeline } = createFullHandPipeline();
    const motion = new MotionEngine({ profile: "raw" });
    const events: MotionEvent[] = [];
    dispatcher.subscribe((e) => events.push(e));

    const raisedInput = (ts: number) =>
      motion.processPoseFrame(
        buildHandPoseInput(ts, { leftWrist: { x: 0.35, y: 0.2 } })
      );

    // Start confirming at 1000
    pipeline.process(raisedInput(1000));
    // Duplicate timestamp 1000 -> rejected
    expect(pipeline.process(raisedInput(1000))).toEqual([]);
    // Backwards timestamp 950 -> rejected
    expect(pipeline.process(raisedInput(950))).toEqual([]);

    // Confirm at 1090 -> HAND_RAISE started
    const started = pipeline.process(raisedInput(1090));
    expect(started).toHaveLength(1);
    expect(started[0]!.action).toBe("HAND_RAISE");
    expect(started[0]!.phase).toBe("started");

    // Long frame gap (1500ms > 250ms maxFrameGapMs) -> closes active event with timeout, no false started
    const gapEvents = pipeline.process(raisedInput(2600));
    expect(gapEvents.every((e) => e.phase === "ended" && e.endReason === "timeout")).toBe(
      true
    );

    // Low confidence input -> produces 0 started events
    const lowConf = motion.processPoseFrame(
      buildHandPoseInput(2700, { leftWrist: { x: 0.35, y: 0.2, conf: 0.1 } })
    );
    const lowConf2 = motion.processPoseFrame(
      buildHandPoseInput(2800, { leftWrist: { x: 0.35, y: 0.2, conf: 0.1 } })
    );
    expect(pipeline.process(lowConf)).toEqual([]);
    expect(pipeline.process(lowConf2)).toEqual([]);
    expect(events.some((e) => e.phase === "started" && e.timestamp >= 2600)).toBe(false);
  });

  it("isolates multiple playerIds and dispatches simultaneous actions starting on the same frame in order", () => {
    const { dispatcher, pipeline } = createFullHandPipeline();
    const motionP1 = new MotionEngine({ playerId: "player-1", profile: "raw" });
    const motionP2 = new MotionEngine({ playerId: "player-2", profile: "raw" });

    const dispatched: MotionEvent[] = [];
    dispatcher.subscribe((e) => dispatched.push(e));

    // Player 1: starts REACH_RIGHT at t=1000 (300ms confirm) and raises left hand at t=1220 (80ms confirm)
    // so both HAND_RAISE and REACH_RIGHT start on the exact same frame at t=1300!
    const p1ReachOnly = (ts: number) =>
      motionP1.processPoseFrame(
        buildHandPoseInput(ts, {
          rightElbow: { x: 0.72, y: 0.4 },
          rightWrist: { x: 0.84, y: 0.4 },
        })
      );
    const p1Combo = (ts: number) =>
      motionP1.processPoseFrame(
        buildHandPoseInput(ts, {
          leftWrist: { x: 0.35, y: 0.2 },
          rightElbow: { x: 0.72, y: 0.4 },
          rightWrist: { x: 0.84, y: 0.4 },
        })
      );

    // Player 2: stays neutral
    const p2Neutral = (ts: number) =>
      motionP2.processPoseFrame(buildHandPoseInput(ts));

    pipeline.process(p1ReachOnly(1000));
    pipeline.process(p2Neutral(1000));
    pipeline.process(p1ReachOnly(1150));
    pipeline.process(p2Neutral(1150));
    pipeline.process(p1Combo(1220));
    pipeline.process(p2Neutral(1220));

    const p1Start = pipeline.process(p1Combo(1300));
    const p2Idle = pipeline.process(p2Neutral(1300));

    expect(p2Idle).toEqual([]);
    expect(p1Start.map((e) => e.action)).toEqual(["HAND_RAISE", "REACH_RIGHT"]);
    expect(p1Start.every((e) => e.phase === "started" && e.playerId === "player-1")).toBe(
      true
    );

    // Ongoing frame preserves monotonic order
    pipeline.process(p1Combo(1340));
    // End both simultaneously
    const p1End = pipeline.process(
      motionP1.processPoseFrame(buildHandPoseInput(1390))
    );
    expect(p1End.map((e) => e.action)).toEqual(["HAND_RAISE", "REACH_RIGHT"]);
    expect(p1End.every((e) => e.phase === "ended" && e.endReason === "completed")).toBe(
      true
    );

    // Verify monotonic timestamps & unique sequential IDs on dispatcher output
    for (let i = 1; i < dispatched.length; i++) {
      expect(dispatched[i]!.timestamp).toBeGreaterThanOrEqual(
        dispatched[i - 1]!.timestamp
      );
      expect(dispatched[i]!.eventId).not.toBe(dispatched[i - 1]!.eventId);
    }
  });

  it("supports simultaneous two-hand lateral reach (REACH_LEFT + REACH_RIGHT)", () => {
    const { pipeline } = createFullHandPipeline();
    const motion = new MotionEngine({ profile: "raw" });

    const twoReach = (ts: number) =>
      motion.processPoseFrame(
        buildHandPoseInput(ts, {
          leftElbow: { x: 0.28, y: 0.4 },
          leftWrist: { x: 0.16, y: 0.4 },
          rightElbow: { x: 0.72, y: 0.4 },
          rightWrist: { x: 0.84, y: 0.4 },
        })
      );

    // Hold both lateral reaches for 300ms (REACH_CONFIRM_MS) with <= 150ms spacing (< 250ms maxFrameGapMs)
    pipeline.process(twoReach(1000));
    pipeline.process(twoReach(1150));
    const started = pipeline.process(twoReach(1300));
    expect(started.map((e) => e.action)).toEqual(["REACH_LEFT", "REACH_RIGHT"]);
    expect(started.every((e) => e.phase === "started")).toBe(true);
  });
});
