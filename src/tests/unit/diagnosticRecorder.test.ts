import { describe, expect, it } from "vitest";
import { createStandardMotionDetectorFactories } from "../../events/index.ts";
import { GuidedTestRunner } from "../../events/GuidedTestRunner.ts";
import {
  DEFAULT_MAX_RECORDED_FRAMES,
  MotionDiagnosticRecorder,
  replayRecordedSessionSync,
} from "../../events/MotionDiagnosticRecorder.ts";
import type { MotionEvent } from "../../events/MotionEventsAPI.ts";
import { MovementEventDispatcher } from "../../events/MovementEventDispatcher.ts";
import { MovementEventPipeline } from "../../events/MovementEventPipeline.ts";
import { MotionEngine } from "../../human/MotionEngine.ts";
import type { MotionPoseInput, MotionRawLandmark } from "../../human/MotionOutputAPI.ts";
import { POSE_LANDMARK_NAMES } from "../../human/PoseTypes.ts";

function buildRawInputs(
  samples: Array<{
    ts: number;
    x?: number;
    shoulderY?: number;
    hipY?: number;
    wristY?: number;
  }>
): MotionPoseInput[] {
  return samples.map((s, idx) => {
    const cx = s.x ?? 0.5;
    const sy = s.shoulderY ?? 0.35;
    const hy = s.hipY ?? 0.6;
    const landmarks: MotionRawLandmark[] = POSE_LANDMARK_NAMES.map((name, lmIdx) => {
      const base: MotionRawLandmark = {
        index: lmIdx,
        name,
        x: cx,
        y: (sy + hy) / 2,
        z: 0,
        confidence: 0.94,
      };
      if (lmIdx === 11) {
        base.x = cx - 0.1;
        base.y = sy;
      } else if (lmIdx === 12) {
        base.x = cx + 0.1;
        base.y = sy;
      } else if (lmIdx === 15) {
        base.x = cx - 0.12;
        base.y = s.wristY ?? sy + 0.15;
      } else if (lmIdx === 16) {
        base.x = cx + 0.12;
        base.y = s.wristY ?? sy + 0.15;
      } else if (lmIdx === 23) {
        base.x = cx - 0.06;
        base.y = hy;
      } else if (lmIdx === 24) {
        base.x = cx + 0.06;
        base.y = hy;
      }
      return base;
    });

    return {
      timestamp: s.ts,
      frameId: idx + 1,
      mirrored: true,
      aspectRatio: 16 / 9,
      detected: true,
      status: "tracking",
      landmarks,
    };
  });
}

describe("MotionDiagnosticRecorder (Diagnostics & Replay)", () => {
  it("records timestamp, stage/subphase, signedDx, signedVx, scaleRatio, and rejectionReason, and replays JSON deterministically", () => {
    const recorder = new MotionDiagnosticRecorder();
    const runner = new GuidedTestRunner();
    const dispatcher = new MovementEventDispatcher();
    recorder.setContextProvider(() => runner.getDiagnosticContext(2200));

    const pipeline = new MovementEventPipeline(
      dispatcher,
      createStandardMotionDetectorFactories(),
      undefined,
      undefined,
      (entry) => recorder.recordDiagnostic(entry)
    );
    const engine = new MotionEngine({ profile: "raw" });
    const liveEvents: MotionEvent[] = [];
    dispatcher.subscribe((evt) => {
      liveEvents.push(evt);
      recorder.recordEvent(evt);
    });

    recorder.start("raw", "1280×720");
    runner.start(1000);
    runner.skipStep(1010); // HAND_RAISE
    runner.skipStep(1020); // REACH_LEFT
    runner.skipStep(1030); // REACH_RIGHT
    runner.skipStep(1040); // MOVE_LEFT

    const inputs = buildRawInputs([
      // Calibrate centered at 0.50
      { ts: 1050, x: 0.5 },
      { ts: 1083, x: 0.5 },
      { ts: 1116, x: 0.5 },
      { ts: 1150, x: 0.5 },
      // Small slow left shift (dx < threshold -> move:low-dx), plus big displacement with low speed
      { ts: 1200, x: 0.44 },
      // Simulated approach scale growth (shoulderY stays high, hipY drops slightly)
      { ts: 1240, x: 0.44, shoulderY: 0.3, hipY: 0.65 },
      // Step left fast cleanly to trigger MOVE_LEFT started
      { ts: 1280, x: 0.36 },
      { ts: 1320, x: 0.3 },
      { ts: 1370, x: 0.25 },
      { ts: 1420, x: 0.22 },
    ]);

    for (const input of inputs) {
      recorder.recordPoseFrame(input);
      const motionState = engine.processPoseFrame(input);
      pipeline.process(motionState);
    }
    recorder.stop();

    const bundle = recorder.buildBundle();
    expect(bundle.frames).toHaveLength(inputs.length);
    const diags = bundle.diagnostics;
    expect(diags.length).toBeGreaterThan(0);

    // Must record MOVE diagnostics with stage/subphase, signedDx, signedVx, and rejectionReason
    const moveReject = diags.find(
      (d) =>
        d.action === "MOVE_LEFT" &&
        d.decision === "rejected" &&
        typeof d.rejectionReason === "string"
    );
    expect(moveReject).toBeDefined();
    expect(moveReject!.testStage).toBe("MOVE_LEFT");
    expect(moveReject!.signedDx).toBeTypeOf("number");
    expect(moveReject!.signedVx).toBeTypeOf("number");

    // Must record CROUCH scaleRatio on scale growth frame
    const crouchDiag = diags.find(
      (d) => d.action === "CROUCH" && (d.scaleRatio ?? 1) > 1.08
    );
    expect(crouchDiag).toBeDefined();
    expect(crouchDiag!.rejectionReason).toBeTypeOf("string");

    // Serialize -> parse -> replay deterministically and confirm identical events
    const serialized = JSON.stringify(bundle);
    const parsed = MotionDiagnosticRecorder.parseBundle(serialized);

    const replayDispatcher = new MovementEventDispatcher();
    const replayEvents: MotionEvent[] = [];
    replayDispatcher.subscribe((e) => replayEvents.push(e));
    const replayPipeline = new MovementEventPipeline(
      replayDispatcher,
      createStandardMotionDetectorFactories()
    );
    const replayEngine = new MotionEngine({ profile: parsed.profile });

    for (const frame of parsed.frames) {
      replayPipeline.process(replayEngine.processPoseFrame(frame));
    }

    expect(replayEvents.map((e) => ({ action: e.action, phase: e.phase, ts: e.timestamp }))).toEqual(
      liveEvents.map((e) => ({ action: e.action, phase: e.phase, ts: e.timestamp }))
    );
  });

  it("uses >= 20000 default frame limit, preserves calibration head & flags overflow cleanly", () => {
    const defaultRecorder = new MotionDiagnosticRecorder();
    expect(defaultRecorder.getMaxFrames()).toBeGreaterThanOrEqual(20000);
    expect(DEFAULT_MAX_RECORDED_FRAMES).toBeGreaterThanOrEqual(20000);

    const bounded = new MotionDiagnosticRecorder(4, 50);
    bounded.start("action", "1280×720");
    const inputs = buildRawInputs([
      { ts: 1000 },
      { ts: 1033 },
      { ts: 1066 },
      { ts: 1100 },
      { ts: 1133 },
      { ts: 1166 },
    ]);
    for (const f of inputs) {
      bounded.recordPoseFrame(f);
    }
    bounded.stop();

    const bundle = bounded.buildBundle();
    expect(bounded.isFrameLimitExceeded()).toBe(true);
    expect(bounded.getDroppedRecordedFrames()).toBe(2);
    expect(bundle.frameLimitExceeded).toBe(true);
    expect(bundle.droppedRecordedFrames).toBe(2);
    expect(bundle.frames).toHaveLength(4);
    // Calibration/head timestamps preserved (1000..1100, NOT shifted off!)
    expect(bundle.frames.map((f) => f.timestamp)).toEqual([1000, 1033, 1066, 1100]);
  });

  it("records begin/complete manual calibration markers and replays exact same events as live run", () => {
    const recorder = new MotionDiagnosticRecorder();
    const dispatcher = new MovementEventDispatcher();
    const pipeline = new MovementEventPipeline(
      dispatcher,
      createStandardMotionDetectorFactories()
    );
    const engine = new MotionEngine({ profile: "raw" });
    const liveEvents: MotionEvent[] = [];
    dispatcher.subscribe((evt) => {
      liveEvents.push(evt);
      recorder.recordEvent(evt);
    });

    recorder.start("raw", "1280×720");

    // Manual calibration begins BEFORE frame 0 while user sits/walks into place for frames 0..3
    recorder.recordCalibrationMarker({
      type: "begin",
      countdownSeconds: 3,
      playerId: "player-1",
      timestamp: 950,
    });
    pipeline.beginManualCalibration(3, "player-1", 950);

    const preCalibrationFrames = buildRawInputs([
      { ts: 1000, shoulderY: 0.5, hipY: 0.72 },
      { ts: 1033, shoulderY: 0.5, hipY: 0.72 },
      { ts: 1066, shoulderY: 0.5, hipY: 0.72 },
      { ts: 1100, shoulderY: 0.5, hipY: 0.72 },
    ]);
    for (const f of preCalibrationFrames) {
      recorder.recordPoseFrame(f);
      pipeline.process(engine.processPoseFrame(f));
    }

    // Countdown completes cleanly before frame 4 -> now standing frames lock calibration, then crouch triggers
    recorder.recordCalibrationMarker({
      type: "complete",
      playerId: "player-1",
      timestamp: 1120,
    });
    pipeline.completeManualCalibration("player-1");

    // Crouch frames updated to >= 0.80*scale shoulder drop (provisional 0.32 fixture superseded by calibrated 0.80 threshold)
    const postCalibrationFrames = buildRawInputs([
      { ts: 1140, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1173, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1206, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1240, shoulderY: 0.35, hipY: 0.6 },
      { ts: 1280, shoulderY: 0.57, hipY: 0.82 },
      { ts: 1320, shoulderY: 0.57, hipY: 0.82 },
      { ts: 1370, shoulderY: 0.57, hipY: 0.82 },
    ]);
    for (const f of postCalibrationFrames) {
      recorder.recordPoseFrame(f);
      pipeline.process(engine.processPoseFrame(f));
    }
    recorder.stop();

    const parsed = MotionDiagnosticRecorder.parseBundle(
      JSON.stringify(recorder.buildBundle())
    );
    expect(parsed.calibrationMarkers).toHaveLength(2);

    const replayDispatcher = new MovementEventDispatcher();
    const replayPipeline = new MovementEventPipeline(
      replayDispatcher,
      createStandardMotionDetectorFactories()
    );
    const replayEngine = new MotionEngine({ profile: parsed.profile });
    const replayEvents = replayRecordedSessionSync(
      parsed,
      replayEngine,
      replayPipeline
    );

    expect(liveEvents.some((e) => e.action === "CROUCH" && e.phase === "started")).toBe(
      true
    );
    expect(
      replayEvents.map((e) => ({
        action: e.action,
        phase: e.phase,
        ts: e.timestamp,
      }))
    ).toEqual(
      liveEvents.map((e) => ({
        action: e.action,
        phase: e.phase,
        ts: e.timestamp,
      }))
    );
  });
});
