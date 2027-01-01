import { describe, expect, it } from "vitest";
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

function buildStepSequence(
  samples: Array<{ ts: number; x: number }>,
  playerId = "player-1"
) {
  const engine = new MotionEngine({ playerId, profile: "raw" });
  return samples.map((s, idx) => {
    const landmarks: MotionRawLandmark[] = POSE_LANDMARK_NAMES.map((name, lmIdx) => {
      const base: MotionRawLandmark = {
        index: lmIdx,
        name,
        x: s.x,
        y: 0.5,
        z: 0,
        confidence: 0.92,
      };
      if (lmIdx === 11) {
        base.x = s.x - 0.1;
        base.y = 0.35;
      } else if (lmIdx === 12) {
        base.x = s.x + 0.1;
        base.y = 0.35;
      } else if (lmIdx === 23) {
        base.x = s.x - 0.06;
        base.y = 0.6;
      } else if (lmIdx === 24) {
        base.x = s.x + 0.06;
        base.y = 0.6;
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

describe("Aşama 3 Integration: MOVE_LEFT / MOVE_RIGHT Pipeline", () => {
  it("handles fast movement followed by long frame gap without false started on recovery, while preserving hand detectors", () => {
    const dispatcher = new MovementEventDispatcher();
    const pipeline = new MovementEventPipeline(dispatcher, [
      () => new HandRaiseDetector(),
      () => createReachLeftDetector(),
      () => createReachRightDetector(),
      ...createMoveDetectorFactories(),
    ]);

    const events: MotionEvent[] = [];
    dispatcher.subscribe((e) => events.push(e));

    const states = buildStepSequence([
      { ts: 1000, x: 0.5 },
      { ts: 1033, x: 0.5 },
      { ts: 1066, x: 0.5 },
      { ts: 1100, x: 0.5 },
      // Fast step right (>= 80ms past threshold)
      { ts: 1140, x: 0.62 },
      { ts: 1185, x: 0.66 },
      { ts: 1230, x: 0.69 },
      // Long 1200ms frame gap (> maxFrameGapMs = 250ms) -> closes MOVE_RIGHT with timeout
      { ts: 2400, x: 0.25 },
      { ts: 2440, x: 0.25 },
      { ts: 2480, x: 0.25 },
    ]);

    for (const s of states) {
      pipeline.process(s);
    }

    const moveRightStarted = events.filter(
      (e) => e.action === "MOVE_RIGHT" && e.phase === "started"
    );
    const moveRightTimeout = events.filter(
      (e) =>
        e.action === "MOVE_RIGHT" &&
        e.phase === "ended" &&
        e.endReason === "timeout"
    );
    const falseMoveLeftAfterGap = events.filter(
      (e) =>
        e.action === "MOVE_LEFT" &&
        e.phase === "started" &&
        e.timestamp >= 2400
    );

    expect(moveRightStarted).toHaveLength(1);
    expect(moveRightTimeout).toHaveLength(1);
    expect(falseMoveLeftAfterGap).toHaveLength(0);
  });
});
