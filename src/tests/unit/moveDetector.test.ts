import { describe, expect, it } from "vitest";
import { MotionEventFactory } from "../../events/MotionEventFactory.ts";
import {
  createDefaultMotionEventThresholds,
  type ActionDetectorContext,
} from "../../events/MotionEventsAPI.ts";
import { createMoveDetectorPair } from "../../events/MoveDetector.ts";
import { MotionEngine } from "../../human/MotionEngine.ts";
import type { MotionPoseInput, MotionRawLandmark } from "../../human/MotionOutputAPI.ts";
import { POSE_LANDMARK_NAMES } from "../../human/PoseTypes.ts";

function makeBodyAtX(
  timestamp: number,
  centerX: number,
  options?: {
    playerId?: string;
    status?: MotionPoseInput["status"];
    detected?: boolean;
    hipConf?: number;
  }
) {
  const detected = options?.detected ?? true;
  const conf = options?.hipConf ?? 0.92;
  const landmarks: MotionRawLandmark[] = detected
    ? POSE_LANDMARK_NAMES.map((name, idx) => {
        const base: MotionRawLandmark = {
          index: idx,
          name,
          x: centerX,
          y: 0.5,
          z: 0,
          confidence: 0.92,
        };
        if (idx === 11) {
          base.x = centerX - 0.1;
          base.y = 0.35;
        } else if (idx === 12) {
          base.x = centerX + 0.1;
          base.y = 0.35;
        } else if (idx === 23) {
          base.x = centerX - 0.06;
          base.y = 0.6; // bodyScale = 0.25
          base.confidence = conf;
        } else if (idx === 24) {
          base.x = centerX + 0.06;
          base.y = 0.6;
          base.confidence = conf;
        }
        return base;
      })
    : [];

  const engine = new MotionEngine({
    playerId: options?.playerId ?? "player-1",
    profile: "raw",
  });
  return engine.processPoseFrame({
    timestamp,
    frameId: 1,
    mirrored: true,
    detected,
    status: options?.status ?? (detected ? "tracking" : "lost"),
    landmarks,
  });
}

function makeRawMotionSequence(
  samples: Array<{
    ts: number;
    x: number;
    status?: MotionPoseInput["status"];
    detected?: boolean;
    hipConf?: number;
  }>,
  playerId = "player-1"
) {
  const engine = new MotionEngine({ playerId, profile: "raw" });
  return samples.map((s, idx) => {
    const detected = s.detected ?? true;
    const conf = s.hipConf ?? 0.92;
    const landmarks: MotionRawLandmark[] = detected
      ? POSE_LANDMARK_NAMES.map((name, lmIdx) => {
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
            base.confidence = conf;
          } else if (lmIdx === 24) {
            base.x = s.x + 0.06;
            base.y = 0.6;
            base.confidence = conf;
          }
          return base;
        })
      : [];
    return engine.processPoseFrame({
      timestamp: s.ts,
      frameId: idx + 1,
      mirrored: true,
      detected,
      status: s.status ?? (detected ? "tracking" : "lost"),
      landmarks,
    });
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

describe("MoveDetector: MOVE_LEFT & MOVE_RIGHT (Aşama 3 - TDD)", () => {
  it("1 & 2. Emits zero events during initial calibration and locks baseline after player settles", () => {
    const { left, right } = createMoveDetectorPair();
    const ctx = createContext();

    // Player walks/shifts from 0.30 -> 0.50 during initial calibration, then settles at 0.50, then steps right
    const states = makeRawMotionSequence([
      { ts: 1000, x: 0.3 },
      { ts: 1040, x: 0.38 },
      { ts: 1080, x: 0.46 },
      { ts: 1120, x: 0.5 },
      { ts: 1160, x: 0.5 },
      { ts: 1200, x: 0.5 },
      { ts: 1240, x: 0.5 },
    ]);

    for (const s of states) {
      expect(left.process(s, ctx)).toEqual([]);
      expect(right.process(s, ctx)).toEqual([]);
    }

    // Continuing from settled 0.50 -> 0.66 triggers MOVE_RIGHT (not MOVE_LEFT)
    const fullSeq = makeRawMotionSequence([
      { ts: 1000, x: 0.3 },
      { ts: 1040, x: 0.38 },
      { ts: 1080, x: 0.46 },
      { ts: 1120, x: 0.5 },
      { ts: 1160, x: 0.5 },
      { ts: 1200, x: 0.5 },
      { ts: 1240, x: 0.5 },
      { ts: 1280, x: 0.56 },
      { ts: 1320, x: 0.63 },
      { ts: 1360, x: 0.66 },
      { ts: 1410, x: 0.68 },
    ]);
    const pair2 = createMoveDetectorPair();
    const ctx2 = createContext();
    const rightOut = [];
    const leftOut = [];
    for (const s of fullSeq) {
      leftOut.push(...pair2.left.process(s, ctx2));
      rightOut.push(...pair2.right.process(s, ctx2));
    }
    expect(leftOut).toEqual([]);
    expect(rightOut.some((e) => e.phase === "started")).toBe(true);
  });

  it("detects MOVE_RIGHT started -> ongoing -> ended when stopping at new position, then MOVE_LEFT from new reference", () => {
    const { left, right } = createMoveDetectorPair();
    const ctx = createContext();

    const seq = makeRawMotionSequence([
      // Calibrate steady at x=0.50 (4 frames)
      { ts: 1000, x: 0.5 },
      { ts: 1033, x: 0.5 },
      { ts: 1066, x: 0.5 },
      { ts: 1100, x: 0.5 },
      // Step right steadily: 0.50 -> 0.68 (dx = +0.18 >= 0.42*0.25 = 0.105, vx > 0.22/s)
      { ts: 1140, x: 0.56 },
      { ts: 1180, x: 0.62 },
      { ts: 1230, x: 0.66 },
      { ts: 1280, x: 0.68 },
      // Hold/stop at new position 0.68 -> MOVE_RIGHT ends and recalibrates to ~0.68
      { ts: 1320, x: 0.68 },
      { ts: 1360, x: 0.68 },
      { ts: 1400, x: 0.68 },
      { ts: 1450, x: 0.68 },
      { ts: 1500, x: 0.68 },
      // Settle recalibration frames
      { ts: 1550, x: 0.68 },
      { ts: 1600, x: 0.68 },
      { ts: 1650, x: 0.68 },
      // Now step left from 0.68 -> 0.52 (still right of original 0.50, MUST trigger MOVE_LEFT!)
      { ts: 1700, x: 0.62 },
      { ts: 1740, x: 0.56 },
      { ts: 1790, x: 0.52 },
      { ts: 1840, x: 0.5 },
    ]);

    const leftEvents = [];
    const rightEvents = [];
    for (const s of seq) {
      const l = left.process(s, ctx);
      const r = right.process(s, ctx);
      // Mutual exclusion: never both active simultaneously
      expect(left.isActive() && right.isActive()).toBe(false);
      leftEvents.push(...l);
      rightEvents.push(...r);
    }

    expect(rightEvents.some((e) => e.phase === "started")).toBe(true);
    expect(rightEvents.some((e) => e.phase === "ongoing")).toBe(true);
    expect(rightEvents.some((e) => e.phase === "ended" && e.endReason === "completed")).toBe(true);
    // Repeated started must never occur inside one movement
    expect(rightEvents.filter((e) => e.phase === "started")).toHaveLength(1);

    expect(leftEvents.some((e) => e.phase === "started")).toBe(true);
    expect(leftEvents.filter((e) => e.phase === "started")).toHaveLength(1);
  });

  it("ignores tiny horizontal sway and single-frame spikes without shifting baseline", () => {
    const { left, right } = createMoveDetectorPair();
    const ctx = createContext();

    const seq = makeRawMotionSequence([
      { ts: 1000, x: 0.5 },
      { ts: 1033, x: 0.5 },
      { ts: 1066, x: 0.5 },
      { ts: 1100, x: 0.5 },
      // Small sway ±0.03 (< 0.105 threshold) over several frames
      { ts: 1140, x: 0.53 },
      { ts: 1180, x: 0.48 },
      { ts: 1220, x: 0.52 },
      { ts: 1260, x: 0.49 },
      // Single-frame spike to 0.70 then immediately back to 0.50
      { ts: 1300, x: 0.7 },
      { ts: 1333, x: 0.5 },
      { ts: 1366, x: 0.5 },
    ]);

    for (const s of seq) {
      expect(left.process(s, ctx)).toEqual([]);
      expect(right.process(s, ctx)).toEqual([]);
    }
  });

  it("handles direction reversal mid-move cleanly (MOVE_RIGHT ends -> MOVE_LEFT starts)", () => {
    const { left, right } = createMoveDetectorPair();
    const ctx = createContext();

    const seq = makeRawMotionSequence([
      { ts: 1000, x: 0.5 },
      { ts: 1033, x: 0.5 },
      { ts: 1066, x: 0.5 },
      { ts: 1100, x: 0.5 },
      // Move right (>= 80ms above 0.605)
      { ts: 1140, x: 0.62 },
      { ts: 1185, x: 0.66 },
      { ts: 1230, x: 0.69 },
      // Reverse strongly left
      { ts: 1270, x: 0.62 },
      { ts: 1310, x: 0.55 },
      { ts: 1350, x: 0.48 },
      { ts: 1400, x: 0.42 },
      { ts: 1450, x: 0.36 },
      { ts: 1500, x: 0.32 },
      { ts: 1550, x: 0.3 },
    ]);

    const rEvts = [];
    const lEvts = [];
    for (const s of seq) {
      const l = left.process(s, ctx);
      const r = right.process(s, ctx);
      expect(left.isActive() && right.isActive()).toBe(false);
      lEvts.push(...l);
      rEvts.push(...r);
    }

    expect(rEvts.some((e) => e.phase === "started")).toBe(true);
    expect(rEvts.some((e) => e.phase === "ended")).toBe(true);
    expect(lEvts.some((e) => e.phase === "started")).toBe(true);
  });

  it("tolerates brief occlusion during move and recalibrates cleanly after prolonged tracking loss", () => {
    const { left, right } = createMoveDetectorPair();
    const ctx = createContext();

    const seq = makeRawMotionSequence([
      { ts: 1000, x: 0.5 },
      { ts: 1033, x: 0.5 },
      { ts: 1066, x: 0.5 },
      { ts: 1100, x: 0.5 },
      // Move left (>= 80ms past threshold 0.395)
      { ts: 1140, x: 0.38 },
      { ts: 1185, x: 0.34 },
      { ts: 1230, x: 0.31 },
      // Brief 80ms occlusion (< 200ms) -> stays active
      { ts: 1310, x: 0.31, detected: false, status: "reacquiring" },
      // Valid again -> continues ongoing
      { ts: 1350, x: 0.28 },
      // Prolonged occlusion (> 200ms) -> ends with lost
      { ts: 1400, x: 0.28, detected: false, status: "lost" },
      { ts: 1650, x: 0.28, detected: false, status: "lost" },
      // Reappear far away at x=0.75 -> must recalibrate silently without false MOVE_RIGHT
      { ts: 1700, x: 0.75 },
      { ts: 1740, x: 0.75 },
      { ts: 1780, x: 0.75 },
      { ts: 1820, x: 0.75 },
    ]);

    const lEvts = [];
    const rEvts = [];
    for (const s of seq) {
      lEvts.push(...left.process(s, ctx));
      rEvts.push(...right.process(s, ctx));
    }

    expect(lEvts.some((e) => e.phase === "started")).toBe(true);
    expect(lEvts.some((e) => e.phase === "ended" && e.endReason === "lost")).toBe(true);
    // Reappearing at x=0.75 after loss must NOT trigger false MOVE_RIGHT
    expect(rEvts).toEqual([]);
    // Dummy check that makeBodyAtX helper works cleanly too
    expect(makeBodyAtX(2000, 0.75).bodyCenter?.x).toBeCloseTo(0.75, 3);
  });

  it("completes MOVE_RIGHT started when step accelerates past threshold then decelerates to plant foot during 80ms confirm", () => {
    const { left, right } = createMoveDetectorPair();
    const ctx = createContext();

    const seq = makeRawMotionSequence([
      // Calibrate at 0.50
      { ts: 1000, x: 0.5 },
      { ts: 1033, x: 0.5 },
      { ts: 1066, x: 0.5 },
      { ts: 1100, x: 0.5 },
      // Step right quickly past 0.42*0.25=0.105 (x=0.62, strong vx), then decelerate smoothly as foot lands (0.64 -> 0.645 -> 0.645)
      { ts: 1140, x: 0.62 }, // confirm starts here (+0.12 >= 0.105, vx = +3.0)
      { ts: 1185, x: 0.64 }, // vx slows to +0.44
      { ts: 1230, x: 0.642 }, // vx slows to +0.04 (< 0.22), but displacement holds -> must emit started!
      { ts: 1280, x: 0.642 },
    ]);

    const rEvents = [];
    for (const s of seq) {
      left.process(s, ctx);
      rEvents.push(...right.process(s, ctx));
    }

    expect(rEvents.some((e) => e.phase === "started")).toBe(true);
  });

  it("captures brisk side step crossing dx threshold around ~0.25 iso units/s (real-camera 80s step curve)", () => {
    const { left, right } = createMoveDetectorPair();
    const ctx = createContext();

    const seq = makeRawMotionSequence([
      { ts: 1000, x: 0.5 },
      { ts: 1033, x: 0.5 },
      { ts: 1066, x: 0.5 },
      { ts: 1100, x: 0.5 },
      // Step left reaching dx=0.58*scale right as velocity eases to ~0.25 iso/s (0.19 width/s)
      { ts: 1134, x: 0.44 },
      { ts: 1168, x: 0.42 },
      { ts: 1202, x: 0.40 },
      { ts: 1236, x: 0.39 }, // dx ~ 0.44 (0.587*k), vx ~ 0.22-0.25 iso/s >= 0.17*k
      { ts: 1270, x: 0.38 },
      { ts: 1304, x: 0.37 },
      { ts: 1338, x: 0.365 },
    ]);

    const lEvents = [];
    for (const s of seq) {
      lEvents.push(...left.process(s, ctx));
      right.process(s, ctx);
    }

    expect(lEvents.some((e) => e.phase === "started")).toBe(true);
  });
});
