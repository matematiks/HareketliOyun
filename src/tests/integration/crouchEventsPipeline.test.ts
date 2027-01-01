import { describe, expect, it } from "vitest";
import { CrouchDetector } from "../../events/CrouchDetector.ts";
import { HandRaiseDetector } from "../../events/HandRaiseDetector.ts";
import type { MotionEvent } from "../../events/MotionEventsAPI.ts";
import { createMoveDetectorFactories } from "../../events/MoveDetector.ts";
import { MovementEventDispatcher } from "../../events/MovementEventDispatcher.ts";
import { MovementEventPipeline } from "../../events/MovementEventPipeline.ts";
import {
  createReachLeftDetector,
  createReachRightDetector,
} from "../../events/ReachDetector.ts";
import { MotionEngine } from "../../human/MotionEngine.ts";
import type { MotionRawLandmark } from "../../human/MotionOutputAPI.ts";
import { POSE_LANDMARK_NAMES } from "../../human/PoseTypes.ts";

function buildPoseSequence(
  samples: Array<{ ts: number; shoulderY?: number; hipY?: number; leftWristY?: number }>
) {
  const engine = new MotionEngine({ profile: "raw" });
  return samples.map((s, idx) => {
    const sy = s.shoulderY ?? 0.35;
    const hy = s.hipY ?? 0.6;
    const landmarks: MotionRawLandmark[] = POSE_LANDMARK_NAMES.map((name, lmIdx) => {
      const base: MotionRawLandmark = {
        index: lmIdx,
        name,
        x: 0.5,
        y: 0.5,
        z: 0,
        confidence: 0.92,
      };
      if (lmIdx === 11) {
        base.x = 0.4;
        base.y = sy;
      } else if (lmIdx === 12) {
        base.x = 0.6;
        base.y = sy;
      } else if (lmIdx === 15) {
        base.x = 0.36;
        base.y = s.leftWristY ?? sy + 0.15;
      } else if (lmIdx === 23) {
        base.x = 0.44;
        base.y = hy;
      } else if (lmIdx === 24) {
        base.x = 0.56;
        base.y = hy;
      }
      return base;
    });
    return engine.processPoseFrame({
      timestamp: s.ts,
      frameId: idx + 1,
      mirrored: true,
      detected: true,
      status: "tracking",
      landmarks,
    });
  });
}

describe("Aşama 4 Integration: CROUCH Pipeline (10 & 11: duplicate/backwards ts & long frame gap)", () => {
  it("handles duplicate, backwards, and long-gap timestamps safely without affecting hand/move detectors", () => {
    const dispatcher = new MovementEventDispatcher();
    const pipeline = new MovementEventPipeline(dispatcher, [
      () => new HandRaiseDetector(),
      () => createReachLeftDetector(),
      () => createReachRightDetector(),
      ...createMoveDetectorFactories(),
      () => new CrouchDetector(),
    ]);

    const events: MotionEvent[] = [];
    dispatcher.subscribe((e) => events.push(e));

    const states = buildPoseSequence([
      { ts: 1000 },
      { ts: 1033 },
      { ts: 1066 },
      { ts: 1100 },
      // Start full crouch (shoulderDropNorm >= 0.80 threshold; provisional 0.32 fixture updated to match real-trace calibration)
      { ts: 1140, shoulderY: 0.57, hipY: 0.82 },
      { ts: 1230, shoulderY: 0.57, hipY: 0.82 },
    ]);

    for (const s of states) {
      pipeline.process(s);
    }

    // 10. Duplicate and backwards timestamps -> 0 events
    const dupState = states[states.length - 1]!;
    expect(pipeline.process(dupState)).toEqual([]);
    const backState = { ...dupState, timestamp: 1100 };
    expect(pipeline.process(backState)).toEqual([]);

    // 11. Long frame gap (1000ms > 250ms maxFrameGapMs) -> closes active CROUCH with timeout, no false started
    const afterGap = buildPoseSequence([
      { ts: 2300, shoulderY: 0.57, hipY: 0.82 },
    ])[0]!;
    const gapEvents = pipeline.process(afterGap);
    expect(gapEvents.some((e) => e.action === "CROUCH" && e.phase === "ended" && e.endReason === "timeout")).toBe(
      true
    );
    expect(gapEvents.some((e) => e.phase === "started")).toBe(false);
    expect(events.filter((e) => e.action === "CROUCH" && e.phase === "started")).toHaveLength(1);
  });
});
