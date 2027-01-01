import { describe, expect, it } from "vitest";
import { createStandardMotionDetectorFactories } from "../../events/index.ts";
import type { MotionEvent } from "../../events/MotionEventsAPI.ts";
import { MovementEventDispatcher } from "../../events/MovementEventDispatcher.ts";
import { MovementEventPipeline } from "../../events/MovementEventPipeline.ts";
import { MotionEngine } from "../../human/MotionEngine.ts";
import type { MotionPoseInput, MotionRawLandmark } from "../../human/MotionOutputAPI.ts";
import { POSE_LANDMARK_NAMES } from "../../human/PoseTypes.ts";

interface PoseSample {
  ts: number;
  x?: number;
  shoulderY?: number;
  hipY?: number;
  detected?: boolean;
  status?: MotionPoseInput["status"];
}

function buildMotionStates(samples: PoseSample[], playerId = "player-1") {
  const engine = new MotionEngine({ playerId, profile: "action" });
  return samples.map((s, idx) => {
    const detected = s.detected ?? true;
    const cx = s.x ?? 0.5;
    const sy = s.shoulderY ?? 0.35;
    const hy = s.hipY ?? 0.6;
    const landmarks: MotionRawLandmark[] = detected
      ? POSE_LANDMARK_NAMES.map((name, lmIdx) => {
          const base: MotionRawLandmark = {
            index: lmIdx,
            name,
            x: cx,
            y: (sy + hy) / 2,
            z: 0,
            confidence: 0.94,
          };
          if (lmIdx === 0) {
            base.x = cx;
            base.y = sy - 0.14;
          } else if (lmIdx === 11) {
            base.x = cx - 0.1;
            base.y = sy;
          } else if (lmIdx === 12) {
            base.x = cx + 0.1;
            base.y = sy;
          } else if (lmIdx === 23) {
            base.x = cx - 0.06;
            base.y = hy;
          } else if (lmIdx === 24) {
            base.x = cx + 0.06;
            base.y = hy;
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

describe("Shared PostureReference Real-World Scenarios (TDD)", () => {
  it("Scenario 1 (Seated start): recovers standing baseline after standing up so subsequent crouch triggers CROUCH", () => {
    const dispatcher = new MovementEventDispatcher();
    const pipeline = new MovementEventPipeline(
      dispatcher,
      createStandardMotionDetectorFactories()
    );
    const events: MotionEvent[] = [];
    dispatcher.subscribe((e) => events.push(e));

    const samples: PoseSample[] = [
      // Start seated (lower in frame) for 6 frames
      { ts: 1000, shoulderY: 0.5, hipY: 0.72 },
      { ts: 1033, shoulderY: 0.5, hipY: 0.72 },
      { ts: 1066, shoulderY: 0.5, hipY: 0.72 },
      { ts: 1100, shoulderY: 0.5, hipY: 0.72 },
      { ts: 1133, shoulderY: 0.5, hipY: 0.72 },
      { ts: 1166, shoulderY: 0.5, hipY: 0.72 },
      // User stands up to full standing posture (0.35 / 0.60) and holds steady
      { ts: 1200, shoulderY: 0.44, hipY: 0.67 },
      { ts: 1233, shoulderY: 0.39, hipY: 0.63 },
      { ts: 1266, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1300, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1333, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1366, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1400, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1433, shoulderY: 0.35, hipY: 0.6 },
      // Now user crouches down deeply (>= 0.80*scale; note shoulderWidthIso=0.267 gives scale=0.307, so +0.27 = 0.88*scale)
      { ts: 1480, shoulderY: 0.62, hipY: 0.87 },
      { ts: 1520, shoulderY: 0.62, hipY: 0.87 },
      { ts: 1560, shoulderY: 0.62, hipY: 0.87 },
      { ts: 1600, shoulderY: 0.62, hipY: 0.87 },
      { ts: 1640, shoulderY: 0.62, hipY: 0.87 },
      { ts: 1680, shoulderY: 0.62, hipY: 0.87 },
    ];

    for (const s of buildMotionStates(samples)) {
      pipeline.process(s);
    }

    const crouchStarts = events.filter(
      (e) => e.action === "CROUCH" && e.phase === "started" && e.timestamp >= 1480
    );
    expect(crouchStarts.length).toBeGreaterThanOrEqual(1);
  });

  it("Scenario 2 (Tracking loss & return crouched): preserves standing baseline across brief loss so standing up then crouching triggers CROUCH", () => {
    const dispatcher = new MovementEventDispatcher();
    const pipeline = new MovementEventPipeline(
      dispatcher,
      createStandardMotionDetectorFactories()
    );
    const events: MotionEvent[] = [];
    dispatcher.subscribe((e) => events.push(e));

    const samples: PoseSample[] = [
      // Calibrate upright
      { ts: 1000, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1033, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1066, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1100, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1133, shoulderY: 0.35, hipY: 0.6 },
      // Tracking lost briefly (~500ms)
      { ts: 1180, detected: false, status: "lost" },
      { ts: 1360, detected: false, status: "lost" },
      { ts: 1540, detected: false, status: "lost" },
      // Returns already crouched for ~200ms (>= 0.80*scale with scale=0.307)
      { ts: 1680, shoulderY: 0.62, hipY: 0.87 },
      { ts: 1720, shoulderY: 0.62, hipY: 0.87 },
      { ts: 1760, shoulderY: 0.62, hipY: 0.87 },
      { ts: 1800, shoulderY: 0.62, hipY: 0.87 },
      { ts: 1840, shoulderY: 0.62, hipY: 0.87 },
      // Stands back up fully (exceeds cooldown)
      { ts: 1900, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1950, shoulderY: 0.35, hipY: 0.6 },
      { ts: 2000, shoulderY: 0.35, hipY: 0.6 },
      { ts: 2050, shoulderY: 0.35, hipY: 0.6 },
      { ts: 2100, shoulderY: 0.35, hipY: 0.6 },
      { ts: 2150, shoulderY: 0.35, hipY: 0.6 },
      // Crouches again (>= 0.80*scale) -> MUST trigger CROUCH
      { ts: 2200, shoulderY: 0.62, hipY: 0.87 },
      { ts: 2240, shoulderY: 0.62, hipY: 0.87 },
      { ts: 2280, shoulderY: 0.62, hipY: 0.87 },
      { ts: 2320, shoulderY: 0.62, hipY: 0.87 },
      { ts: 2360, shoulderY: 0.62, hipY: 0.87 },
    ];

    for (const s of buildMotionStates(samples)) {
      pipeline.process(s);
    }

    const crouchAfterReturn = events.filter(
      (e) => e.action === "CROUCH" && e.phase === "started" && e.timestamp >= 2200
    );
    expect(crouchAfterReturn.length).toBeGreaterThanOrEqual(1);
  });

  it("Scenario 3 (Slow leftward drift): adapts reference while upright & slow so a crisp right step triggers MOVE_RIGHT", () => {
    const dispatcher = new MovementEventDispatcher();
    const pipeline = new MovementEventPipeline(
      dispatcher,
      createStandardMotionDetectorFactories()
    );
    const events: MotionEvent[] = [];
    dispatcher.subscribe((e) => events.push(e));

    const samples: PoseSample[] = [
      // Calibrate upright at center x = 0.50
      { ts: 1000, x: 0.5 },
      { ts: 1033, x: 0.5 },
      { ts: 1066, x: 0.5 },
      { ts: 1100, x: 0.5 },
      { ts: 1133, x: 0.5 },
    ];

    // Slow drift left from 0.50 to 0.32 over 2400ms (vx = -0.075/s -> below MOVE_LEFT)
    let ts = 1170;
    const driftSteps = 60;
    for (let i = 1; i <= driftSteps; i++) {
      ts += 40;
      const x = 0.5 - (0.18 * i) / driftSteps;
      samples.push({ ts, x });
    }

    // Brief steady pause at 0.32
    samples.push({ ts: (ts += 40), x: 0.32 });
    samples.push({ ts: (ts += 40), x: 0.32 });

    // Crisp right step from 0.32 -> 0.51 (+0.19 step over ~160ms; still far below old 0.50 + 0.105 = 0.605!)
    const stepStartTs = ts + 40;
    samples.push({ ts: (ts += 40), x: 0.39 });
    samples.push({ ts: (ts += 40), x: 0.46 });
    samples.push({ ts: (ts += 40), x: 0.49 });
    samples.push({ ts: (ts += 40), x: 0.51 });
    samples.push({ ts: (ts += 40), x: 0.51 });
    samples.push({ ts: (ts += 40), x: 0.51 });

    for (const s of buildMotionStates(samples)) {
      pipeline.process(s);
    }

    const falseMoveLeft = events.filter(
      (e) => e.action === "MOVE_LEFT" && e.phase === "started"
    );
    const moveRightStep = events.filter(
      (e) =>
        e.action === "MOVE_RIGHT" &&
        e.phase === "started" &&
        e.timestamp >= stepStartTs
    );

    expect(falseMoveLeft).toEqual([]);
    expect(moveRightStep.length).toBeGreaterThanOrEqual(1);
  });

  it("Scenario 4 (Reset leak fix): resets pipeline cleanly hundreds of times with zero retained player states or leaks", () => {
    const dispatcher = new MovementEventDispatcher();
    const pipeline = new MovementEventPipeline(
      dispatcher,
      createStandardMotionDetectorFactories()
    );

    const warmup = buildMotionStates([
      { ts: 1000 },
      { ts: 1033 },
      { ts: 1066 },
      { ts: 1100 },
    ]);

    for (let i = 0; i < 200; i++) {
      for (const s of warmup) {
        pipeline.process(s);
      }
      expect(pipeline.getPostureCalibrationSnapshot("player-1").status).toBe(
        "calibrated"
      );
      pipeline.reset();
      expect(pipeline.getPostureCalibrationSnapshot("player-1").status).toBe(
        "waiting"
      );
    }

    // Subsequent run still calibrates & triggers CROUCH cleanly (>= 0.80*scale threshold with scale=0.307)
    const afterResets = buildMotionStates([
      { ts: 2000 },
      { ts: 2033 },
      { ts: 2066 },
      { ts: 2100 },
      { ts: 2140, shoulderY: 0.62, hipY: 0.87 },
      { ts: 2180, shoulderY: 0.62, hipY: 0.87 },
      { ts: 2220, shoulderY: 0.62, hipY: 0.87 },
      { ts: 2260, shoulderY: 0.62, hipY: 0.87 },
      { ts: 2300, shoulderY: 0.62, hipY: 0.87 },
    ]);
    const events: MotionEvent[] = [];
    for (const s of afterResets) {
      events.push(...pipeline.process(s));
    }
    expect(events.some((e) => e.action === "CROUCH" && e.phase === "started")).toBe(
      true
    );
  });

  it("Scenario 5 (Manual calibration countdown): holds detection during countdown and locks upright posture once completed", () => {
    const dispatcher = new MovementEventDispatcher();
    const pipeline = new MovementEventPipeline(
      dispatcher,
      createStandardMotionDetectorFactories()
    );

    pipeline.beginManualCalibration(3, "player-1", 1000);
    expect(pipeline.getPostureCalibrationSnapshot("player-1")).toEqual({
      status: "counting-down",
      countdownSeconds: 3,
    });

    // Crouching frames during countdown must emit 0 CROUCH events
    const duringCountdown = buildMotionStates([
      { ts: 1100, shoulderY: 0.43, hipY: 0.69 },
      { ts: 1200, shoulderY: 0.43, hipY: 0.69 },
      { ts: 1300, shoulderY: 0.43, hipY: 0.69 },
      { ts: 1400, shoulderY: 0.43, hipY: 0.69 },
    ]);
    for (const s of duringCountdown) {
      expect(pipeline.process(s)).toEqual([]);
    }
    pipeline.tickManualCalibration(1, "player-1");
    expect(pipeline.getPostureCalibrationSnapshot("player-1").countdownSeconds).toBe(1);

    // Complete countdown -> status waiting until 4 steady upright frames lock calibrated
    pipeline.completeManualCalibration("player-1");
    expect(pipeline.getPostureCalibrationSnapshot("player-1").status).toBe("waiting");

    const postCountdown = buildMotionStates([
      { ts: 1500, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1533, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1566, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1600, shoulderY: 0.35, hipY: 0.6 },
    ]);
    for (const s of postCountdown) {
      pipeline.process(s);
    }
    expect(pipeline.getPostureCalibrationSnapshot("player-1").status).toBe(
      "calibrated"
    );
  });

  it("Scenario 6 (Upper-body-only calibration status): reports calibrated-upper-only when hips are missing, then calibrated once hips appear", () => {
    const dispatcher = new MovementEventDispatcher();
    const pipeline = new MovementEventPipeline(
      dispatcher,
      createStandardMotionDetectorFactories()
    );

    // Build shoulder-only frames (hips invalid)
    const upperOnlyStates = buildMotionStates([
      { ts: 1000 },
      { ts: 1033 },
      { ts: 1066 },
      { ts: 1100 },
    ]).map((s) => ({
      ...s,
      bodyScale: null,
      joints: {
        ...s.joints,
        left_hip: { ...s.joints.left_hip, valid: false, position: null, velocity: null, confidence: 0.1 },
        right_hip: { ...s.joints.right_hip, valid: false, position: null, velocity: null, confidence: 0.1 },
      },
    }));

    for (const s of upperOnlyStates) {
      pipeline.process(s);
    }
    expect(pipeline.getPostureCalibrationSnapshot("player-1").status).toBe(
      "calibrated-upper-only"
    );

    // Once hips become visible & steady upright, status upgrades to full "calibrated"
    const fullBodyStates = buildMotionStates([
      { ts: 1140 },
      { ts: 1180 },
      { ts: 1220 },
      { ts: 1260 },
    ]);
    for (const s of fullBodyStates) {
      pipeline.process(s);
    }
    expect(pipeline.getPostureCalibrationSnapshot("player-1").status).toBe(
      "calibrated"
    );
  });
});
