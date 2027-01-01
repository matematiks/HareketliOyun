import { describe, expect, it } from "vitest";
import { GuidedTestRunner } from "../../events/GuidedTestRunner.ts";
import { MotionEventFactory } from "../../events/MotionEventFactory.ts";
import type { MotionActionType } from "../../events/MotionEventsAPI.ts";

describe("GuidedTestRunner (On-Screen Real-Camera Coach)", () => {
  it("walks through calibration, counts 5/5 reps & false events, runs approach + natural phases, and exports Markdown report", () => {
    const runner = new GuidedTestRunner();
    const factory = new MotionEventFactory();
    runner.updateTelemetry({
      resolution: "1280×720",
      fps: 30,
      pipelineP95Ms: 16.4,
      loopError: null,
    });

    let ts = 1000;
    runner.start(ts);
    expect(runner.getStage()).toBe("calibration");

    // During 6s countdown
    const midCal = runner.tick(ts + 3000, "counting-down");
    expect(midCal.calibrationCountdownTick).toBe(3);

    // At 6s countdown ends -> completes calibration
    const endCal = runner.tick(ts + 6000, "waiting");
    expect(endCal.calibrationCountdownCompleted).toBe(true);

    // Calibration locks -> transitions automatically to HAND_RAISE (Step 1)
    ts += 6200;
    const locked = runner.tick(ts, "calibrated");
    expect(locked.stageChanged).toBe(true);
    expect(runner.getStage()).toBe("HAND_RAISE");

    // Helper to trigger 5 reps for any action stage after settle delay
    const runFiveReps = (
      action: Exclude<MotionActionType, "JUMP">,
      falseAction?: MotionActionType
    ) => {
      const startAt = ts + 1500; // past 1200ms settle window
      if (falseAction) {
        runner.recordEvent(
          factory.create("player-1", {
            action: falseAction,
            phase: "started",
            confidence: 0.8,
            timestamp: startAt,
          }),
          startAt
        );
      }
      for (let i = 1; i <= 5; i++) {
        const repTs = startAt + i * 200;
        runner.recordEvent(
          factory.create("player-1", {
            action,
            phase: "started",
            confidence: 0.92,
            timestamp: repTs,
          }),
          repTs
        );
      }
      // Pause for 900ms completion flash to auto-advance
      ts = startAt + 1200 + 950;
      const adv = runner.tick(ts, "calibrated");
      expect(adv.stageChanged).toBe(true);
    };

    runFiveReps("HAND_RAISE");
    expect(runner.getStage()).toBe("REACH_LEFT");

    runFiveReps("REACH_LEFT", "MOVE_LEFT");
    expect(runner.getStage()).toBe("REACH_RIGHT");

    runFiveReps("REACH_RIGHT");
    expect(runner.getStage()).toBe("MOVE_LEFT");

    runFiveReps("MOVE_LEFT");
    expect(runner.getStage()).toBe("MOVE_RIGHT");

    runFiveReps("MOVE_RIGHT");
    expect(runner.getStage()).toBe("CROUCH");

    runFiveReps("CROUCH");
    expect(runner.getStage()).toBe("approach");

    // Approach stage triggers a false CROUCH
    const approachEventTs = ts + 2000;
    runner.recordEvent(
      factory.create("player-1", {
        action: "CROUCH",
        phase: "started",
        confidence: 0.78,
        timestamp: approachEventTs,
      }),
      approachEventTs
    );
    ts += 12500;
    runner.tick(ts, "calibrated");
    expect(runner.getStage()).toBe("natural");

    // Natural stage triggers 1 false MOVE_LEFT
    const naturalEventTs = ts + 5000;
    runner.recordEvent(
      factory.create("player-1", {
        action: "MOVE_LEFT",
        phase: "started",
        confidence: 0.7,
        timestamp: naturalEventTs,
      }),
      naturalEventTs
    );
    ts += 121000;
    runner.tick(ts, "calibrated");
    expect(runner.getStage()).toBe("completed");

    const md = runner.getView(ts).reportMarkdown;
    expect(md).toContain("Çözünürlük: 1280×720 | FPS: 30 | Pipeline P95: 16.4 ms");
    expect(md).toContain("| `HAND_RAISE` | 5/5 | Yok |");
    expect(md).toContain("| `REACH_LEFT` | 5/5 | MOVE_LEFT (1) |");
    expect(md).toContain("| `CROUCH` | 5/5 | Yok |");
    expect(md).toContain("Yaklaşıp uzaklaşma sonucu: CROUCH (1)");
    expect(md).toContain("2 dk doğal harekette yanlış olaylar: MOVE_LEFT (1)");
  });

  it("auto-advances an action step on timeout with partial count if 5 reps are not reached", () => {
    const runner = new GuidedTestRunner();
    const factory = new MotionEventFactory();
    runner.start(1000);
    runner.skipStep(1100);
    expect(runner.getStage()).toBe("HAND_RAISE");

    // Record only 2 reps, then hit timeout (> 26.2s)
    runner.recordEvent(
      factory.create("player-1", {
        action: "HAND_RAISE",
        phase: "started",
        confidence: 0.9,
        timestamp: 3000,
      }),
      3000
    );
    runner.recordEvent(
      factory.create("player-1", {
        action: "HAND_RAISE",
        phase: "started",
        confidence: 0.9,
        timestamp: 4000,
      }),
      4000
    );

    const res = runner.tick(28000, "calibrated");
    expect(res.stageChanged).toBe(true);
    expect(runner.getStage()).toBe("REACH_LEFT");
    expect(runner.getView(28000).results[0]!.detected).toBe(2);
  });

  it("reports expected return-to-center opposite MOVE separately from genuine false events", () => {
    const runner = new GuidedTestRunner();
    const factory = new MotionEventFactory();
    let ts = 1000;
    runner.start(ts);
    runner.skipStep((ts += 100)); // HAND_RAISE
    runner.skipStep((ts += 100)); // REACH_LEFT
    runner.skipStep((ts += 100)); // REACH_RIGHT
    runner.skipStep((ts += 100)); // MOVE_LEFT
    expect(runner.getStage()).toBe("MOVE_LEFT");

    ts += 1500;
    // Step left started & ended -> enters "return" subphase
    runner.recordEvent(
      factory.create("player-1", { action: "MOVE_LEFT", phase: "started", confidence: 0.9, timestamp: ts }),
      ts
    );
    ts += 250;
    runner.recordEvent(
      factory.create("player-1", { action: "MOVE_LEFT", phase: "ended", endReason: "completed", confidence: 0.9, timestamp: ts }),
      ts
    );

    // Opposite MOVE_RIGHT during return -> recorded in returnMoves, NOT falseEvents
    ts += 200;
    runner.recordEvent(
      factory.create("player-1", { action: "MOVE_RIGHT", phase: "started", confidence: 0.9, timestamp: ts }),
      ts
    );

    const md = runner.buildReportMarkdown();
    expect(md).toContain("| `MOVE_LEFT` | 1/5 | Yok (dönüş: MOVE_RIGHT (1)) |");
  });
});
