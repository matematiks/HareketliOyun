import { describe, expect, it } from "vitest";
import { MotionEventFactory } from "../../events/MotionEventFactory.ts";
import {
  createDefaultMotionEventThresholds,
  type ActionDetectorContext,
} from "../../events/MotionEventsAPI.ts";
import {
  createReachDetectorPair,
  createReachLeftDetector,
  createReachRightDetector,
} from "../../events/ReachDetector.ts";
import { MotionEngine } from "../../human/MotionEngine.ts";
import type { MotionRawLandmark } from "../../human/MotionOutputAPI.ts";
import { POSE_LANDMARK_NAMES } from "../../human/PoseTypes.ts";

function makeReachState(
  timestamp: number,
  options?: {
    mirrored?: boolean;
    leftElbow?: { x: number; y: number };
    leftWrist?: { x: number; y: number; conf?: number };
    rightElbow?: { x: number; y: number };
    rightWrist?: { x: number; y: number; conf?: number };
  }
) {
  const engine = new MotionEngine({ profile: "raw" });
  const mirrored = options?.mirrored ?? true;
  // When mirrored=true, left_shoulder is at screen-left (0.40), right_shoulder at screen-right (0.60).
  // When mirrored=false, right_shoulder is at screen-left (0.40), left_shoulder at screen-right (0.60).
  const lsX = mirrored ? 0.4 : 0.6;
  const rsX = mirrored ? 0.6 : 0.4;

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
      base.x = lsX;
      base.y = 0.4;
    } else if (idx === 12) {
      base.x = rsX;
      base.y = 0.4;
    } else if (idx === 13) {
      base.x = options?.leftElbow?.x ?? (mirrored ? 0.36 : 0.64);
      base.y = options?.leftElbow?.y ?? 0.52;
    } else if (idx === 14) {
      base.x = options?.rightElbow?.x ?? (mirrored ? 0.64 : 0.36);
      base.y = options?.rightElbow?.y ?? 0.52;
    } else if (idx === 15) {
      base.x = options?.leftWrist?.x ?? (mirrored ? 0.37 : 0.63);
      base.y = options?.leftWrist?.y ?? 0.6;
      base.confidence = options?.leftWrist?.conf ?? 0.92;
    } else if (idx === 16) {
      base.x = options?.rightWrist?.x ?? (mirrored ? 0.63 : 0.37);
      base.y = options?.rightWrist?.y ?? 0.6;
      base.confidence = options?.rightWrist?.conf ?? 0.92;
    } else if (idx === 23) {
      base.x = 0.44;
      base.y = 0.65; // bodyScale = 0.25, bodyCenter.x = 0.5
    } else if (idx === 24) {
      base.x = 0.56;
      base.y = 0.65;
    }
    return base;
  });

  return engine.processPoseFrame({
    timestamp,
    frameId: 1,
    mirrored,
    detected: true,
    status: "tracking",
    landmarks,
  });
}

function createContext(): ActionDetectorContext {
  const factory = new MotionEventFactory();
  return {
    playerId: "player-1",
    thresholds: createDefaultMotionEventThresholds(),
    createEvent: (draft) => factory.create("player-1", draft),
  };
}

describe("ReachDetector: REACH_LEFT & REACH_RIGHT (Aşama 2 - TDD)", () => {
  it("maps screen-left reach to REACH_LEFT and screen-right reach to REACH_RIGHT in BOTH mirrored=true and mirrored=false", () => {
    for (const mirrored of [true, false]) {
      const reachLeft = createReachLeftDetector();
      const reachRight = createReachRightDetector();
      const ctx = createContext();

      // Extend arm toward screen-left (x = 0.20, elbow at 0.30, shoulder at 0.40).
      // Threshold note: REACH_CONFIRM_MS was raised from shared 80ms to 300ms to suppress
      // fast upward HAND_RAISE sweeps; frame timings span >= 300ms accordingly.
      const leftReachPose = mirrored
        ? { leftElbow: { x: 0.3, y: 0.4 }, leftWrist: { x: 0.2, y: 0.4 } }
        : { rightElbow: { x: 0.3, y: 0.4 }, rightWrist: { x: 0.2, y: 0.4 } };

      expect(reachLeft.process(makeReachState(1000, { mirrored, ...leftReachPose }), ctx)).toEqual([]);
      expect(reachLeft.process(makeReachState(1090, { mirrored, ...leftReachPose }), ctx)).toEqual([]);
      const leftStart = reachLeft.process(makeReachState(1300, { mirrored, ...leftReachPose }), ctx);
      expect(leftStart).toHaveLength(1);
      expect(leftStart[0]!.action).toBe("REACH_LEFT");
      expect(leftStart[0]!.phase).toBe("started");

      // REACH_RIGHT must NOT trigger during screen-left reach
      expect(reachRight.process(makeReachState(1300, { mirrored, ...leftReachPose }), ctx)).toEqual([]);

      // Retract arm -> REACH_LEFT ends
      const leftEnd = reachLeft.process(makeReachState(1350, { mirrored }), ctx);
      expect(leftEnd).toHaveLength(1);
      expect(leftEnd[0]!.phase).toBe("ended");

      // Extend arm toward screen-right (x = 0.80, elbow at 0.70, shoulder at 0.60)
      const rightReachPose = mirrored
        ? { rightElbow: { x: 0.7, y: 0.4 }, rightWrist: { x: 0.8, y: 0.4 } }
        : { leftElbow: { x: 0.7, y: 0.4 }, leftWrist: { x: 0.8, y: 0.4 } };

      expect(reachRight.process(makeReachState(1400, { mirrored, ...rightReachPose }), ctx)).toEqual([]);
      expect(reachRight.process(makeReachState(1550, { mirrored, ...rightReachPose }), ctx)).toEqual([]);
      const rightStart = reachRight.process(makeReachState(1700, { mirrored, ...rightReachPose }), ctx);
      expect(rightStart).toHaveLength(1);
      expect(rightStart[0]!.action).toBe("REACH_RIGHT");
      expect(rightStart[0]!.phase).toBe("started");
    }
  });

  it("rejects bent-elbow / invalid geometry even if wrist is shifted laterally", () => {
    const reachLeft = createReachLeftDetector();
    const ctx = createContext();

    // Wrist at x=0.25, but elbow is tucked downward/folded sharply (angle < 120 deg)
    const bentPose = {
      leftElbow: { x: 0.42, y: 0.6 },
      leftWrist: { x: 0.25, y: 0.4 },
    };

    expect(reachLeft.process(makeReachState(1000, bentPose), ctx)).toEqual([]);
    expect(reachLeft.process(makeReachState(1100, bentPose), ctx)).toEqual([]);
  });

  it("prevents flickering inside the hysteresis band", () => {
    const reachRight = createReachRightDetector();
    const ctx = createContext();

    const fullReach = {
      rightElbow: { x: 0.7, y: 0.4 },
      rightWrist: { x: 0.8, y: 0.4 }, // dx from bodyCenter(0.5) = 0.30 >= 0.80*k*scale
    };
    reachRight.process(makeReachState(1000, fullReach), ctx);
    reachRight.process(makeReachState(1150, fullReach), ctx);
    const s = reachRight.process(makeReachState(1300, fullReach), ctx);
    expect(s[0]!.phase).toBe("started");

    // Slightly pull back into hysteresis band (x = 0.70, strictly inside hold geometry) -> stays ongoing
    const bandReach = {
      rightElbow: { x: 0.65, y: 0.4 },
      rightWrist: { x: 0.7, y: 0.4 },
    };
    const mid = reachRight.process(makeReachState(1340, bandReach), ctx);
    expect(mid).toHaveLength(1);
    expect(mid[0]!.phase).toBe("ongoing");

    // Pull back past exit threshold -> ends cleanly
    const end = reachRight.process(makeReachState(1380), ctx);
    expect(end).toHaveLength(1);
    expect(end[0]!.phase).toBe("ended");
    expect(end[0]!.endReason).toBe("completed");
  });

  it("suppresses weaker counter-arm reach during prominent reach and briefly after retract, then allows later opposite reach", () => {
    const { left, right } = createReachDetectorPair();
    const ctx = createContext();

    // Prominent right reach (dxCenter = 0.36 -> 1.44 * scale) while left arm mildly extends out for balance (dxCenter = 0.25 -> 1.00 * scale, diff = 0.44 >= 0.25)
    const rightDominant = {
      rightElbow: { x: 0.72, y: 0.4 },
      rightWrist: { x: 0.86, y: 0.4 },
      leftElbow: { x: 0.33, y: 0.4 },
      leftWrist: { x: 0.25, y: 0.4 },
    };

    // Hold dominant right reach for 300ms confirm window
    right.process(makeReachState(1000, rightDominant), ctx);
    left.process(makeReachState(1000, rightDominant), ctx);
    right.process(makeReachState(1150, rightDominant), ctx);
    left.process(makeReachState(1150, rightDominant), ctx);
    const rStart = right.process(makeReachState(1300, rightDominant), ctx);
    const lSuppressed = left.process(makeReachState(1300, rightDominant), ctx);
    expect(rStart).toHaveLength(1);
    expect(rStart[0]!.action).toBe("REACH_RIGHT");
    expect(lSuppressed).toEqual([]);

    // Retract right arm -> ends at 1350, short 220ms counter-arm suppression blocks rebound inside [1350, 1570)
    right.process(makeReachState(1350), ctx);
    left.process(makeReachState(1350), ctx);
    const reboundPose = {
      leftElbow: { x: 0.32, y: 0.4 },
      leftWrist: { x: 0.22, y: 0.4 },
    };
    left.process(makeReachState(1400, reboundPose), ctx);
    const lDuringGrace = left.process(makeReachState(1540, reboundPose), ctx);
    expect(lDuringGrace).toEqual([]);

    // Past 220ms brief suppression (> 1570), deliberate 300ms REACH_LEFT works normally!
    left.process(makeReachState(1600, reboundPose), ctx);
    left.process(makeReachState(1750, reboundPose), ctx);
    const lLater = left.process(makeReachState(1900, reboundPose), ctx);
    expect(lLater).toHaveLength(1);
    expect(lLater[0]!.action).toBe("REACH_LEFT");
    expect(lLater[0]!.phase).toBe("started");
  });

  it("rejects upward overhead arm sweeps (HAND_RAISE trajectory) and detects real left reach at dxCenter ~ 1.15 * scale", () => {
    const { left, right } = createReachDetectorPair();
    const ctx = createContext();

    // Upward diagonal sweep toward overhead (rightWrist above shoulder by 0.32 * scale = 0.08 -> y = 0.32)
    const overheadSweep = {
      rightElbow: { x: 0.67, y: 0.36 },
      rightWrist: { x: 0.74, y: 0.32 },
    };
    // Upward diagonal sweep held >= 300ms is still rejected by horizontal-plane constraint
    right.process(makeReachState(1000, overheadSweep), ctx);
    right.process(makeReachState(1150, overheadSweep), ctx);
    expect(right.process(makeReachState(1300, overheadSweep), ctx)).toEqual([]);

    // Real horizontal left reach with slight torso lean toward target (dxCenter ~ 1.15 * scale, dxShoulder ~ 0.88 * scale) held 300ms
    const leanLeftEngine = new MotionEngine({ profile: "raw" });
    const makeLeanLeftState = (ts: number) =>
      leanLeftEngine.processPoseFrame({
        timestamp: ts,
        frameId: 1,
        mirrored: true,
        detected: true,
        status: "tracking",
        landmarks: POSE_LANDMARK_NAMES.map((name, idx) => {
          const lm: MotionRawLandmark = {
            index: idx,
            name,
            x: 0.49,
            y: 0.5,
            z: 0,
            confidence: 0.92,
          };
          if (idx === 11) {
            lm.x = 0.44;
            lm.y = 0.4;
          } else if (idx === 12) {
            lm.x = 0.62;
            lm.y = 0.4;
          } else if (idx === 13) {
            lm.x = 0.36;
            lm.y = 0.4;
          } else if (idx === 15) {
            lm.x = 0.275;
            lm.y = 0.4;
          } else if (idx === 23) {
            lm.x = 0.43;
            lm.y = 0.65;
          } else if (idx === 24) {
            lm.x = 0.55;
            lm.y = 0.65;
          }
          return lm;
        }),
      });
    left.process(makeLeanLeftState(1400), ctx);
    left.process(makeLeanLeftState(1550), ctx);
    const started = left.process(makeLeanLeftState(1700), ctx);
    expect(started).toHaveLength(1);
    expect(started[0]!.action).toBe("REACH_LEFT");
    expect(started[0]!.phase).toBe("started");
  });
});
