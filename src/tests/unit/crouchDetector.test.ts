import { describe, expect, it } from "vitest";
import { CrouchDetector } from "../../events/CrouchDetector.ts";
import { MotionEventFactory } from "../../events/MotionEventFactory.ts";
import {
  createDefaultMotionEventThresholds,
  type ActionDetectorContext,
  type MotionEvent,
} from "../../events/MotionEventsAPI.ts";
import { MotionEngine } from "../../human/MotionEngine.ts";
import type { MotionPoseInput, MotionRawLandmark } from "../../human/MotionOutputAPI.ts";
import { POSE_LANDMARK_NAMES } from "../../human/PoseTypes.ts";

interface PoseFrameSpec {
  ts: number;
  noseY?: number;
  shoulderY?: number;
  hipY?: number;
  centerX?: number;
  conf?: number;
  detected?: boolean;
  status?: MotionPoseInput["status"];
}

function makeCrouchSequence(samples: PoseFrameSpec[], playerId = "player-1") {
  const engine = new MotionEngine({ playerId, profile: "raw" });
  return samples.map((s, idx) => {
    const detected = s.detected ?? true;
    const cx = s.centerX ?? 0.5;
    const conf = s.conf ?? 0.92;
    const shoulderY = s.shoulderY ?? 0.35;
    const hipY = s.hipY ?? 0.6;
    const noseY = s.noseY ?? 0.2;

    const landmarks: MotionRawLandmark[] = detected
      ? POSE_LANDMARK_NAMES.map((name, lmIdx) => {
          const base: MotionRawLandmark = {
            index: lmIdx,
            name,
            x: cx,
            y: 0.5,
            z: 0,
            confidence: conf,
          };
          if (lmIdx === 0) {
            base.x = cx;
            base.y = noseY;
          } else if (lmIdx === 11) {
            base.x = cx - 0.1;
            base.y = shoulderY;
          } else if (lmIdx === 12) {
            base.x = cx + 0.1;
            base.y = shoulderY;
          } else if (lmIdx === 23) {
            base.x = cx - 0.06;
            base.y = hipY;
          } else if (lmIdx === 24) {
            base.x = cx + 0.06;
            base.y = hipY;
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

describe("CrouchDetector (Aşama 4 - TDD)", () => {
  it("1 & 2. Emits zero events while calibrating, even if squatting during calibration, until standing baseline stabilizes", () => {
    const detector = new CrouchDetector();
    const ctx = createContext();

    // Unstable / crouching frames before standing calibration completes
    const states = makeCrouchSequence([
      { ts: 1000, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1040, shoulderY: 0.45, hipY: 0.72 },
      { ts: 1080, shoulderY: 0.48, hipY: 0.75 },
      { ts: 1120, shoulderY: 0.35, hipY: 0.6 },
      // Less than 4 steady standing frames still calibrating
      { ts: 1160, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1200, shoulderY: 0.35, hipY: 0.6 },
    ]);

    for (const s of states) {
      expect(detector.process(s, ctx)).toEqual([]);
    }
    expect(detector.isCalibrated()).toBe(false);

    // 4th steady standing frame locks calibration without emitting events
    const [settled] = makeCrouchSequence([{ ts: 1240, shoulderY: 0.35, hipY: 0.6 }]);
    expect(detector.process(settled!, ctx)).toEqual([]);
    expect(detector.isCalibrated()).toBe(true);
  });

  it("3 & 4. Rejects head-only lowering and shoulder-only slouching (requires hip + shoulder drop together)", () => {
    const detector = new CrouchDetector();
    const ctx = createContext();

    const seq = makeCrouchSequence([
      // Calibrate standing (shoulder=0.35, hip=0.60, nose=0.20, scale=0.25)
      { ts: 1000 },
      { ts: 1033 },
      { ts: 1066 },
      { ts: 1100 },
      // 3. Head-only drops (nose=0.32), shoulders & hips stay at standing height
      { ts: 1140, noseY: 0.32 },
      { ts: 1200, noseY: 0.32 },
      { ts: 1260, noseY: 0.32 },
      // 4. Shoulders drop (slouching forward to 0.46), hips stay at 0.60
      { ts: 1320, noseY: 0.34, shoulderY: 0.46, hipY: 0.6 },
      { ts: 1380, noseY: 0.34, shoulderY: 0.46, hipY: 0.6 },
      { ts: 1450, noseY: 0.34, shoulderY: 0.46, hipY: 0.6 },
    ]);

    for (const s of seq) {
      expect(detector.process(s, ctx)).toEqual([]);
    }
  });

  it("5, 6 & 12. Detects hip+shoulder crouch, prevents hysteresis jitter, handles normal stand-up & cooldown", () => {
    const detector = new CrouchDetector();
    const ctx = createContext();

    const seq = makeCrouchSequence([
      // Calibrate standing (shoulder=0.35, hip=0.60, scale=0.25).
      // Threshold note: shoulderDropNorm entry threshold moved from provisional 0.22 to 0.80
      // based on real trace calibration (rejects 0.28..0.56 side-step lunges), so a genuine
      // crouch fixture uses drop >= 0.85*scale (shoulderY: 0.57, hipY: 0.82 -> +0.22 = 0.88*scale).
      { ts: 1000 },
      { ts: 1033 },
      { ts: 1066 },
      { ts: 1100 },
      // Half-crouch (< 0.80 shoulder drop) must NOT trigger CROUCH
      { ts: 1110, shoulderY: 0.48, hipY: 0.73 },
      // Full crouch: both hip & shoulder drop >= 0.88*scale
      { ts: 1140, shoulderY: 0.57, hipY: 0.82 }, // confirming (< 80ms)
      { ts: 1230, shoulderY: 0.57, hipY: 0.82 }, // >= 80ms -> started!
      // Fluctuate inside hysteresis band (hip=0.645 -> +0.18*scale, shoulder=0.39 -> +0.16*scale) -> stays ongoing!
      { ts: 1270, shoulderY: 0.39, hipY: 0.645 },
      { ts: 1310, shoulderY: 0.4, hipY: 0.65 },
      // Stand back up past exit threshold (hip=0.61 -> +0.04*scale <= 0.12) -> ended (completed)
      { ts: 1360, shoulderY: 0.36, hipY: 0.61 },
      // Immediately crouch again inside cooldown (< 180ms from 1360 -> 1480ms) -> must NOT start yet
      { ts: 1410, shoulderY: 0.57, hipY: 0.82 },
      { ts: 1500, shoulderY: 0.57, hipY: 0.82 },
      // Past cooldown (1360 + 180 = 1540) -> confirms and starts second crouch
      { ts: 1560, shoulderY: 0.57, hipY: 0.82 },
      { ts: 1650, shoulderY: 0.57, hipY: 0.82 },
    ]);

    const events: MotionEvent[] = [];
    for (const s of seq) {
      events.push(...detector.process(s, ctx));
    }

    const started = events.filter((e) => e.phase === "started");
    const ongoing = events.filter((e) => e.phase === "ongoing");
    const ended = events.filter((e) => e.phase === "ended");

    expect(started).toHaveLength(2);
    expect(started[0]!.timestamp).toBe(1230);
    expect(started[1]!.timestamp).toBe(1650);
    expect(ongoing).toHaveLength(2);
    expect(ended).toHaveLength(1);
    expect(ended[0]!.endReason).toBe("completed");
  });

  it("7 & 8. Preserves standing calibration across brief and prolonged tracking loss while closing crouch with endReason='lost'", () => {
    const detector = new CrouchDetector();
    const ctx = createContext();

    const seq = makeCrouchSequence([
      { ts: 1000 },
      { ts: 1033 },
      { ts: 1066 },
      { ts: 1100 },
      // Full crouch (>= 0.80*scale drop)
      { ts: 1140, shoulderY: 0.57, hipY: 0.82 },
      { ts: 1230, shoulderY: 0.57, hipY: 0.82 },
      // 7. Brief 90ms occlusion (< 200ms) -> stays active
      { ts: 1320, detected: false, status: "reacquiring" },
      // Back in crouch -> ongoing
      { ts: 1360, shoulderY: 0.57, hipY: 0.82 },
      // 8. Prolonged occlusion (> 200ms) -> ends with lost, BUT keeps standingHipY calibrated!
      { ts: 1410, detected: false, status: "lost" },
      { ts: 1650, detected: false, status: "lost" },
    ]);

    const events: MotionEvent[] = [];
    for (const s of seq) {
      events.push(...detector.process(s, ctx));
    }

    expect(events.some((e) => e.phase === "started")).toBe(true);
    expect(events.some((e) => e.phase === "ended" && e.endReason === "lost")).toBe(true);
    expect(detector.isCalibrated()).toBe(true);
  });

  it("9. Ignores horizontal player relocation while standing upright without false CROUCH", () => {
    const detector = new CrouchDetector();
    const ctx = createContext();

    const seq = makeCrouchSequence([
      { ts: 1000, centerX: 0.5 },
      { ts: 1033, centerX: 0.5 },
      { ts: 1066, centerX: 0.5 },
      { ts: 1100, centerX: 0.5 },
      // Player steps laterally across frame while standing upright
      { ts: 1140, centerX: 0.42 },
      { ts: 1180, centerX: 0.34 },
      { ts: 1220, centerX: 0.28 },
      { ts: 1260, centerX: 0.28 },
      { ts: 1300, centerX: 0.28 },
      { ts: 1340, centerX: 0.28 },
    ]);

    for (const s of seq) {
      expect(detector.process(s, ctx)).toEqual([]);
    }
    expect(detector.isCalibrated()).toBe(true);
  });

  it("10. Rejects CROUCH during perspective camera approach (scale growth), adapts safely only while upright & steady, and still detects crouch afterwards", () => {
    const detector = new CrouchDetector();
    const ctx = createContext();

    const approachThenCrouch = makeCrouchSequence([
      // Calibrate far standing (shoulder=0.35, hip=0.60, scale=0.25)
      { ts: 1000, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1033, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1066, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1100, shoulderY: 0.35, hipY: 0.6 },
      // User steps closer -> apparent torso expands (0.25 -> 0.35): shoulders ~0.37 (+0.02), hips ~0.72 (+0.12)
      { ts: 1140, shoulderY: 0.36, hipY: 0.66 },
      { ts: 1180, shoulderY: 0.37, hipY: 0.7 },
      { ts: 1220, shoulderY: 0.37, hipY: 0.72 },
      { ts: 1260, shoulderY: 0.37, hipY: 0.72 },
      { ts: 1300, shoulderY: 0.37, hipY: 0.72 },
      { ts: 1340, shoulderY: 0.37, hipY: 0.72 },
      { ts: 1380, shoulderY: 0.37, hipY: 0.72 },
    ]);

    for (const s of approachThenCrouch) {
      expect(detector.process(s, ctx)).toEqual([]);
    }

    // Now at the closer distance (scale=0.35), genuine crouch drops BOTH shoulders & hips together (>= 0.80*scale = +0.28)
    const closerCrouch = makeCrouchSequence([
      { ts: 1440, shoulderY: 0.67, hipY: 1.02 },
      { ts: 1500, shoulderY: 0.67, hipY: 1.02 },
      { ts: 1560, shoulderY: 0.67, hipY: 1.02 },
    ]);

    const crouchEvents: MotionEvent[] = [];
    for (const s of closerCrouch) {
      crouchEvents.push(...detector.process(s, ctx));
    }
    expect(crouchEvents.some((e) => e.phase === "started")).toBe(true);
  });

  it("11. Never adapts standing reference while user stays crouched", () => {
    const detector = new CrouchDetector();
    const ctx = createContext();

    const frames: PoseFrameSpec[] = [
      { ts: 1000, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1033, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1066, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1100, shoulderY: 0.35, hipY: 0.6 },
    ];
    // Hold full crouch for 1.5s -> must stay active and NOT treat crouch as new upright baseline
    for (let t = 1140; t <= 2640; t += 50) {
      frames.push({ ts: t, shoulderY: 0.57, hipY: 0.82 });
    }
    const events: MotionEvent[] = [];
    for (const s of makeCrouchSequence(frames)) {
      events.push(...detector.process(s, ctx));
    }
    expect(events.filter((e) => e.phase === "started")).toHaveLength(1);
    expect(events.some((e) => e.phase === "ended")).toBe(false);
    expect(detector.isActive()).toBe(true);
  });

  it("12. Suppresses false CROUCH while stepping sideways rapidly (lunge dip during MOVE)", () => {
    const detector = new CrouchDetector();
    const ctx = createContext();

    const seq = makeCrouchSequence([
      // Calibrate upright standing at centerX = 0.50
      { ts: 1000, centerX: 0.5, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1033, centerX: 0.5, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1066, centerX: 0.5, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1100, centerX: 0.5, shoulderY: 0.35, hipY: 0.6 },
      // Wide sideways step with natural hip/shoulder dip even exceeding 0.80*scale (isoVx >> 0.18 * k)
      { ts: 1140, centerX: 0.56, shoulderY: 0.56, hipY: 0.81 },
      { ts: 1180, centerX: 0.62, shoulderY: 0.57, hipY: 0.82 },
      { ts: 1230, centerX: 0.68, shoulderY: 0.57, hipY: 0.82 },
      // Stand upright at new side position
      { ts: 1280, centerX: 0.68, shoulderY: 0.35, hipY: 0.6 },
    ]);

    const events: MotionEvent[] = [];
    for (const s of seq) {
      events.push(...detector.process(s, ctx));
    }
    expect(events.some((e) => e.phase === "started")).toBe(false);
  });

  it("13. Rejects shallow half-crouch (< 0.80 shoulderDropNorm) while detecting full crouch (>= 0.80)", () => {
    const detector = new CrouchDetector();
    const ctx = createContext();

    const seq = makeCrouchSequence([
      { ts: 1000, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1033, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1066, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1100, shoulderY: 0.35, hipY: 0.6 },
      // Half-crouch: +0.15 drop -> 0.60*scale (< 0.80 entry threshold) -> must NOT start CROUCH
      { ts: 1140, shoulderY: 0.5, hipY: 0.75 },
      { ts: 1220, shoulderY: 0.5, hipY: 0.75 },
      { ts: 1320, shoulderY: 0.5, hipY: 0.75 },
      // Full crouch: +0.22 drop -> 0.88*scale (>= 0.80) -> MUST start CROUCH
      { ts: 1380, shoulderY: 0.57, hipY: 0.82 },
      { ts: 1470, shoulderY: 0.57, hipY: 0.82 },
    ]);

    const events = seq.flatMap((s) => detector.process(s, ctx));
    const starts = events.filter((e) => e.phase === "started");
    expect(starts).toHaveLength(1);
    expect(starts[0]!.timestamp).toBe(1470);
  });
});
