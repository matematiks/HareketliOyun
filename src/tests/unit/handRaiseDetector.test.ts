import { describe, expect, it } from "vitest";
import { HandRaiseDetector } from "../../events/HandRaiseDetector.ts";
import { MotionEventFactory } from "../../events/MotionEventFactory.ts";
import {
  createDefaultMotionEventThresholds,
  type ActionDetectorContext,
  type MotionEvent,
} from "../../events/MotionEventsAPI.ts";
import { MotionEngine } from "../../human/MotionEngine.ts";
import type { MotionPoseInput, MotionRawLandmark } from "../../human/MotionOutputAPI.ts";
import { POSE_LANDMARK_NAMES } from "../../human/PoseTypes.ts";

function makePoseState(
  timestamp: number,
  options?: {
    playerId?: string;
    status?: MotionPoseInput["status"];
    detected?: boolean;
    leftWristY?: number;
    rightWristY?: number;
    leftWristConf?: number;
    rightWristConf?: number;
  }
) {
  const engine = new MotionEngine({
    playerId: options?.playerId ?? "player-1",
    profile: "raw",
  });
  const detected = options?.detected ?? true;
  const landmarks: MotionRawLandmark[] = detected
    ? POSE_LANDMARK_NAMES.map((name, idx) => {
        const base: MotionRawLandmark = {
          index: idx,
          name,
          x: 0.5,
          y: 0.5,
          z: 0,
          confidence: 0.9,
        };
        if (idx === 11) {
          base.x = 0.4;
          base.y = 0.4; // left_shoulder
        } else if (idx === 12) {
          base.x = 0.6;
          base.y = 0.4; // right_shoulder
        } else if (idx === 23) {
          base.x = 0.44;
          base.y = 0.65; // bodyScale = 0.25
        } else if (idx === 24) {
          base.x = 0.56;
          base.y = 0.65;
        } else if (idx === 15) {
          base.x = 0.35;
          base.y = options?.leftWristY ?? 0.55;
          base.confidence = options?.leftWristConf ?? 0.9;
        } else if (idx === 16) {
          base.x = 0.65;
          base.y = options?.rightWristY ?? 0.55;
          base.confidence = options?.rightWristConf ?? 0.9;
        }
        return base;
      })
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

function createContext(playerId = "player-1"): ActionDetectorContext {
  const factory = new MotionEventFactory();
  return {
    playerId,
    thresholds: createDefaultMotionEventThresholds(),
    createEvent: (draft) => factory.create(playerId, draft),
  };
}

describe("HandRaiseDetector (Aşama 2 - TDD)", () => {
  it("detects left and right hand raises independently with started -> ongoing -> ended", () => {
    const detector = new HandRaiseDetector();
    const ctx = createContext();

    // Neutral resting frames
    expect(detector.process(makePoseState(1000), ctx)).toEqual([]);

    // Raise left wrist above shoulder (0.40 - 0.25*0.25 = 0.3375; use 0.22)
    // Frame 1 (confirming, 0ms elapsed): should not emit started yet
    expect(detector.process(makePoseState(1040, { leftWristY: 0.22 }), ctx)).toEqual([]);
    // Frame 2 (1125 - 1040 = 85ms >= 80ms): emits started with side="left"
    const started = detector.process(makePoseState(1125, { leftWristY: 0.22 }), ctx);
    expect(started).toHaveLength(1);
    expect(started[0]!.action).toBe("HAND_RAISE");
    expect(started[0]!.phase).toBe("started");
    expect(started[0]!.side).toBe("left");

    // Holding hand up -> emits ongoing, never repeated started
    const ongoing = detector.process(makePoseState(1130, { leftWristY: 0.22 }), ctx);
    expect(ongoing).toHaveLength(1);
    expect(ongoing[0]!.phase).toBe("ongoing");
    expect(ongoing[0]!.side).toBe("left");

    // Lower hand -> emits ended
    const ended = detector.process(makePoseState(1180, { leftWristY: 0.52 }), ctx);
    expect(ended).toHaveLength(1);
    expect(ended[0]!.phase).toBe("ended");
    expect(ended[0]!.endReason).toBe("completed");
    expect(ended[0]!.side).toBe("left");

    // Wait past cooldown (180ms) and raise right hand independently
    expect(detector.process(makePoseState(1400, { rightWristY: 0.22 }), ctx)).toEqual([]);
    const rightStart = detector.process(makePoseState(1490, { rightWristY: 0.22 }), ctx);
    expect(rightStart).toHaveLength(1);
    expect(rightStart[0]!.phase).toBe("started");
    expect(rightStart[0]!.side).toBe("right");
  });

  it("produces deterministic side='both' when both hands are raised simultaneously", () => {
    const detector = new HandRaiseDetector();
    const ctx = createContext();

    detector.process(makePoseState(1000, { leftWristY: 0.2, rightWristY: 0.2 }), ctx);
    const events = detector.process(
      makePoseState(1090, { leftWristY: 0.2, rightWristY: 0.2 }),
      ctx
    );

    expect(events).toHaveLength(1);
    expect(events[0]!.phase).toBe("started");
    expect(events[0]!.side).toBe("both");

    // Ongoing while both held
    const ongoing = detector.process(
      makePoseState(1150, { leftWristY: 0.2, rightWristY: 0.2 }),
      ctx
    );
    expect(ongoing[0]!.phase).toBe("ongoing");
    expect(ongoing[0]!.side).toBe("both");
  });

  it("rejects single-frame coordinate spikes and hysteresis-band jitter", () => {
    const detector = new HandRaiseDetector();
    const ctx = createContext();

    // 1-frame spike up, then back down -> no started event
    expect(detector.process(makePoseState(1000, { rightWristY: 0.2 }), ctx)).toEqual([]);
    expect(detector.process(makePoseState(1033, { rightWristY: 0.5 }), ctx)).toEqual([]);

    // Confirm raise
    detector.process(makePoseState(1100, { rightWristY: 0.2 }), ctx);
    const s = detector.process(makePoseState(1190, { rightWristY: 0.2 }), ctx);
    expect(s[0]!.phase).toBe("started");

    // Wrist dips slightly into hysteresis band (shoulder y=0.40, exit > 0.3875; 0.36 must stay ongoing!)
    const hyst = detector.process(makePoseState(1230, { rightWristY: 0.36 }), ctx);
    expect(hyst).toHaveLength(1);
    expect(hyst[0]!.phase).toBe("ongoing");
  });

  it("tolerates brief joint occlusion and emits ended(endReason='lost') after occlusionGraceMs", () => {
    const detector = new HandRaiseDetector();
    const ctx = createContext();

    detector.process(makePoseState(1000, { leftWristY: 0.2 }), ctx);
    const s = detector.process(makePoseState(1090, { leftWristY: 0.2 }), ctx);
    expect(s[0]!.phase).toBe("started");

    // Low confidence for 100ms (< 200ms occlusionGraceMs) -> stays active without premature ended
    const graced: MotionEvent[] = detector.process(
      makePoseState(1190, { leftWristConf: 0.1 }),
      ctx
    );
    expect(graced.some((e) => e.phase === "ended")).toBe(false);

    // Still missing past 200ms grace (at 1320ms, 230ms since last valid) -> ended with endReason="lost"
    const lost = detector.process(makePoseState(1320, { leftWristConf: 0.1 }), ctx);
    expect(lost).toHaveLength(1);
    expect(lost[0]!.phase).toBe("ended");
    expect(lost[0]!.endReason).toBe("lost");
  });

  it("rejects minor chin-level wrist swings during walking/approach while detecting deliberate overhead hand raise", () => {
    const detector = new HandRaiseDetector();
    const ctx = createContext();

    // Shoulder y = 0.40, scale = 0.25 -> minor wrist lift to 0.33 (0.28 * scale above shoulder < 0.35 * scale)
    expect(detector.process(makePoseState(1000, { leftWristY: 0.33 }), ctx)).toEqual([]);
    expect(detector.process(makePoseState(1100, { leftWristY: 0.33 }), ctx)).toEqual([]);
    expect(detector.process(makePoseState(1200, { leftWristY: 0.33 }), ctx)).toEqual([]);

    // Deliberate raise above forehead/head (y = 0.22 -> 0.72 * scale) triggers cleanly
    detector.process(makePoseState(1300, { leftWristY: 0.22 }), ctx);
    const started = detector.process(makePoseState(1400, { leftWristY: 0.22 }), ctx);
    expect(started).toHaveLength(1);
    expect(started[0]!.phase).toBe("started");
  });
});
