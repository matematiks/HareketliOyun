import { describe, expect, it } from "vitest";
import { createStandardMotionDetectorFactories } from "../../events/index.ts";
import { EventMonitorStore } from "../../events/EventMonitorStore.ts";
import { MotionEventFactory } from "../../events/MotionEventFactory.ts";
import { MovementEventDispatcher } from "../../events/MovementEventDispatcher.ts";
import { MovementEventPipeline } from "../../events/MovementEventPipeline.ts";
import { MotionEngine } from "../../human/MotionEngine.ts";
import type { MotionRawLandmark } from "../../human/MotionOutputAPI.ts";
import { POSE_LANDMARK_NAMES } from "../../human/PoseTypes.ts";

function makeRaisedState(ts: number, leftWristY: number) {
  const engine = new MotionEngine({ profile: "raw" });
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
    } else if (idx === 15) {
      base.x = 0.35;
      base.y = leftWristY;
    } else if (idx === 23) {
      base.x = 0.44;
      base.y = 0.65;
    } else if (idx === 24) {
      base.x = 0.56;
      base.y = 0.65;
    }
    return base;
  });

  return engine.processPoseFrame({
    timestamp: ts,
    frameId: 1,
    mirrored: true,
    detected: true,
    status: "tracking",
    landmarks,
  });
}

describe("EventMonitorStore & Stop/Disconnect Cleanup (Step 3)", () => {
  it("bounds history to last 50 transitions and tracks active actions without spamming ongoing", () => {
    const store = new EventMonitorStore(50);
    const factory = new MotionEventFactory();

    for (let i = 0; i < 65; i++) {
      const ts = 1000 + i * 100;
      store.record(
        factory.create("player-1", {
          action: "HAND_RAISE",
          phase: "started",
          side: "left",
          confidence: 0.9,
          timestamp: ts,
        })
      );
      store.record(
        factory.create("player-1", {
          action: "HAND_RAISE",
          phase: "ongoing",
          side: "left",
          confidence: 0.9,
          timestamp: ts + 20,
        })
      );
      store.record(
        factory.create("player-1", {
          action: "HAND_RAISE",
          phase: "ended",
          endReason: "completed",
          side: "left",
          confidence: 0.85,
          timestamp: ts + 50,
        })
      );
    }

    expect(store.getRecentEvents()).toHaveLength(50);
    expect(store.getActiveActions()).toHaveLength(0);
    expect(store.getRecentEvents()[0]!.phase).toBe("ended");
  });

  it("clears active actions cleanly on stop/disconnect reset without leaving stuck events", () => {
    const dispatcher = new MovementEventDispatcher();
    const pipeline = new MovementEventPipeline(
      dispatcher,
      createStandardMotionDetectorFactories()
    );
    const store = new EventMonitorStore(50);
    dispatcher.subscribe((evt) => store.record(evt));

    pipeline.process(makeRaisedState(1000, 0.2));
    pipeline.process(makeRaisedState(1090, 0.2));

    expect(store.getActiveActions().map((a) => a.action)).toContain("HAND_RAISE");

    // Simulate camera stop / disconnect cleanup
    pipeline.reset();
    store.clearActive();

    expect(store.getActiveActions()).toHaveLength(0);

    // After restart, fresh raise works cleanly
    pipeline.process(makeRaisedState(2000, 0.2));
    pipeline.process(makeRaisedState(2090, 0.2));
    expect(store.getActiveActions().map((a) => a.action)).toContain("HAND_RAISE");
  });
});
