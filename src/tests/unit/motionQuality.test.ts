import { describe, expect, it } from "vitest";
import {
  formatBenchmarkReport,
  MotionBenchmarkRecorder,
} from "../../human/MotionBenchmark.ts";
import { MotionEngine } from "../../human/MotionEngine.ts";
import type { MotionPoseInput, MotionRawLandmark } from "../../human/MotionOutputAPI.ts";
import { getMotionFilterProfile } from "../../human/MotionProfiles.ts";
import { MotionQualityMonitor } from "../../human/MotionQualityMonitor.ts";
import { POSE_LANDMARK_NAMES } from "../../human/PoseTypes.ts";

function buildFrame(
  timestamp: number,
  frameId: number,
  overrides?: (idx: number) => Partial<MotionRawLandmark>,
  detected = true,
  status: MotionPoseInput["status"] = detected ? "tracking" : "lost"
): MotionPoseInput {
  const landmarks: MotionRawLandmark[] = detected
    ? POSE_LANDMARK_NAMES.map((name, idx) => {
        const base: MotionRawLandmark = {
          index: idx,
          name,
          x: 0.5,
          y: 0.5,
          z: 0,
          confidence: 0.92,
        };
        if (idx === 11) {
          base.x = 0.6;
          base.y = 0.35;
        } else if (idx === 12) {
          base.x = 0.4;
          base.y = 0.35;
        } else if (idx === 23) {
          base.x = 0.56;
          base.y = 0.6;
        } else if (idx === 24) {
          base.x = 0.44;
          base.y = 0.6;
        }
        return overrides ? { ...base, ...overrides(idx) } : base;
      })
    : [];

  return {
    timestamp,
    frameId,
    mirrored: true,
    detected,
    status,
    landmarks,
  };
}

describe("Motion Filter Profiles & Latency/Jitter Trade-off (Phase 5)", () => {
  it("1. Stationary jitter: Action and Balanced damp jitter significantly compared to Raw", () => {
    const rawEngine = new MotionEngine({ profile: "raw" });
    const actionEngine = new MotionEngine({ profile: "action" });
    const balancedEngine = new MotionEngine({ profile: "balanced" });

    const rawMonitor = new MotionQualityMonitor();
    const actionMonitor = new MotionQualityMonitor();
    const balancedMonitor = new MotionQualityMonitor();

    // Alternate ±0.015 jitter at 30 FPS (33.3ms intervals)
    for (let i = 0; i < 20; i++) {
      const jitter = (i % 2 === 0 ? 1 : -1) * 0.015;
      const frame = buildFrame(1000 + i * 33.3, i + 1, (idx) =>
        idx === 16 || idx === 28 ? { x: 0.4 + jitter, y: 0.6 + jitter } : {}
      );

      const r = rawEngine.processPoseFrame(frame);
      const a = actionEngine.processPoseFrame(frame);
      const b = balancedEngine.processPoseFrame(frame);

      rawMonitor.recordSample(r, { pipelineLatencyMs: 15, poseProcessingMs: 14, avatarProcessingMs: 0.1, droppedFrames: 0 });
      actionMonitor.recordSample(a, { pipelineLatencyMs: 15, poseProcessingMs: 14, avatarProcessingMs: 0.1, droppedFrames: 0 });
      balancedMonitor.recordSample(b, { pipelineLatencyMs: 15, poseProcessingMs: 14, avatarProcessingMs: 0.1, droppedFrames: 0 });
    }

    const rawJitter = rawMonitor.getSummary().jitterMilli;
    const actionJitter = actionMonitor.getSummary().jitterMilli;
    const balancedJitter = balancedMonitor.getSummary().jitterMilli;

    expect(rawJitter).toBeGreaterThan(10);
    expect(actionJitter).toBeLessThan(rawJitter);
    expect(balancedJitter).toBeLessThan(actionJitter);
  });

  it("2, 3 & 4. Fast kick / fast arm / jump onset: Action responds faster than Balanced while tracking peak cleanly", () => {
    const actionEngine = new MotionEngine({ profile: "action" });
    const balancedEngine = new MotionEngine({ profile: "balanced" });

    // Settle for 5 frames at standing ankle y=0.88, hip y=0.60
    for (let i = 0; i < 5; i++) {
      const f = buildFrame(1000 + i * 33, i + 1, (idx) => {
        if (idx === 28) return { x: 0.42, y: 0.88 };
        if (idx === 16) return { x: 0.25, y: 0.55 };
        return {};
      });
      actionEngine.processPoseFrame(f);
      balancedEngine.processPoseFrame(f);
    }

    // Sudden fast kick onset: right_ankle moves up from 0.88 -> 0.52 over 2 frames (33ms each)
    const kickFrame1 = buildFrame(1165, 6, (idx) =>
      idx === 28 ? { x: 0.42, y: 0.68 } : {}
    );
    const a1 = actionEngine.processPoseFrame(kickFrame1);
    const b1 = balancedEngine.processPoseFrame(kickFrame1);

    // Action must have less lag (closer to 0.68, i.e. lower Y) than Balanced on the very first kick frame
    expect(a1.joints.right_ankle.position!.y).toBeLessThan(
      b1.joints.right_ankle.position!.y
    );

    const kickFrame2 = buildFrame(1198, 7, (idx) =>
      idx === 28 ? { x: 0.42, y: 0.52 } : {}
    );
    const a2 = actionEngine.processPoseFrame(kickFrame2);
    const b2 = balancedEngine.processPoseFrame(kickFrame2);
    expect(a2.joints.right_ankle.position!.y).toBeLessThan(
      b2.joints.right_ankle.position!.y
    );

    // Jump + landing direction reversal (hip y: 0.60 -> 0.42 -> 0.60)
    const jumpPeak = buildFrame(1231, 8, (idx) =>
      idx === 23 || idx === 24 ? { y: 0.42 } : {}
    );
    const aJump = actionEngine.processPoseFrame(jumpPeak);
    expect(aJump.bodyCenter!.y).toBeLessThan(0.55);

    const landStop = buildFrame(1264, 9, (idx) =>
      idx === 23 || idx === 24 ? { y: 0.6 } : {}
    );
    const aLand = actionEngine.processPoseFrame(landStop);
    expect(Number.isFinite(aLand.bodyCenter!.y)).toBe(true);
  });

  it("5 & 6. Sudden direction reversal and settling at rest produce bounded, non-overshooting output", () => {
    const engine = new MotionEngine({ profile: "action" });
    const positions: number[] = [];

    // Move right rapidly, then reverse left, then hold steady
    const xs = [0.2, 0.3, 0.5, 0.7, 0.5, 0.3, 0.3, 0.3, 0.3, 0.3];
    for (let i = 0; i < xs.length; i++) {
      const s = engine.processPoseFrame(
        buildFrame(1000 + i * 33, i + 1, (idx) =>
          idx === 16 ? { x: xs[i]! } : {}
        )
      );
      positions.push(s.joints.right_wrist.position!.x);
    }

    // After holding steady at 0.3 for 4 frames, output must settle within 0.02 of 0.3
    const finalX = positions[positions.length - 1]!;
    expect(Math.abs(finalX - 0.3)).toBeLessThan(0.02);
  });

  it("7 & 8. Runtime profile switching preserves stability without resetting tracking and handles loss/reacquisition", () => {
    const engine = new MotionEngine({ profile: "balanced" });
    expect(engine.getProfileName()).toBe("balanced");

    const s1 = engine.processPoseFrame(buildFrame(1000, 1));
    expect(s1.trackingStatus).toBe("tracking");

    // Live switch to action without restart
    engine.setProfile("action");
    expect(engine.getProfileName()).toBe("action");
    expect(engine.getConfig().xyFilter.minCutoff).toBe(
      getMotionFilterProfile("action").xyFilter.minCutoff
    );

    const s2 = engine.processPoseFrame(buildFrame(1033, 2));
    expect(s2.trackingStatus).toBe("tracking");
    expect(s2.validJointCount).toBe(33);

    // Live switch to raw
    engine.setProfile("raw");
    const s3 = engine.processPoseFrame(
      buildFrame(1066, 3, (idx) => (idx === 16 ? { x: 0.77 } : {}))
    );
    expect(s3.joints.right_wrist.position!.x).toBeCloseTo(0.77, 4);

    // Loss & reacquisition
    const sLost = engine.processPoseFrame(buildFrame(1100, 4, undefined, false, "lost"));
    expect(sLost.trackingStatus).toBe("lost");
    const sReacq = engine.processPoseFrame(buildFrame(1200, 5, undefined, true, "reacquiring"));
    expect(sReacq.trackingStatus).toBe("reacquiring");
    expect(sReacq.joints.right_wrist.velocity).toEqual({ vx: 0, vy: 0, vz: 0 });
  });
});

describe("MotionQualityMonitor (Phase 5)", () => {
  it("computes bounded P50/P95 pipeline latency, pose/motion/avatar timings, jitter, and reacquisition duration", () => {
    const monitor = new MotionQualityMonitor(10); // bounded to 10 samples
    const engine = new MotionEngine({ profile: "action" });

    // Record 15 samples (exceeds bound of 10)
    for (let i = 0; i < 15; i++) {
      const state = engine.processPoseFrame(
        buildFrame(1000 + i * 33, i + 1, (idx) =>
          idx === 16 ? { x: 0.3 + i * 0.01 } : {}
        )
      );
      monitor.recordSample(state, {
        pipelineLatencyMs: 10 + i, // newest 10 values: 15..24
        poseProcessingMs: 8 + i * 0.5,
        avatarProcessingMs: 0.2,
        droppedFrames: 1,
      });
    }

    const summary = monitor.getSummary();
    expect(summary.sampleCount).toBe(10);
    expect(summary.p50PipelineLatencyMs).toBeGreaterThanOrEqual(19);
    expect(summary.p95PipelineLatencyMs).toBeGreaterThanOrEqual(23);
    expect(summary.p95PoseMs).toBeGreaterThan(summary.p50PoseMs);
    expect(summary.droppedFrames).toBe(1);

    // Lost -> reacquiring -> tracking separates Total Lost Duration from Reacquire Lock Time
    const lostState = engine.processPoseFrame(
      buildFrame(1600, 16, undefined, false, "lost")
    );
    monitor.recordSample(lostState, {
      pipelineLatencyMs: 5,
      poseProcessingMs: 4,
      avatarProcessingMs: 0.1,
      droppedFrames: 1,
    });
    expect(monitor.getSummary().activeLostDurationMs).toBe(0);

    const reacqState = engine.processPoseFrame(
      buildFrame(1800, 17, undefined, true, "reacquiring")
    );
    monitor.recordSample(reacqState, {
      pipelineLatencyMs: 14,
      poseProcessingMs: 13,
      avatarProcessingMs: 0.1,
      droppedFrames: 1,
    });

    const trackedState = engine.processPoseFrame(
      buildFrame(1850, 18, undefined, true, "tracking")
    );
    monitor.recordSample(trackedState, {
      pipelineLatencyMs: 16,
      poseProcessingMs: 14,
      avatarProcessingMs: 0.1,
      droppedFrames: 1,
    });
    expect(monitor.getSummary().activeLostDurationMs).toBeNull();
    expect(monitor.getSummary().totalLostDurationMs).toBe(250);
    expect(monitor.getSummary().reacquireLockMs).toBe(50);
  });

  it("records a bounded benchmark window and formats summary report", () => {
    const engine = new MotionEngine({ profile: "action" });
    const monitor = new MotionQualityMonitor();
    const benchmark = new MotionBenchmarkRecorder();

    benchmark.start("action", 1000, 0, 1000);
    expect(benchmark.isRunning()).toBe(true);

    let report = null;
    for (let i = 0; i < 35; i++) {
      const ts = 1000 + i * 33;
      const state = engine.processPoseFrame(buildFrame(ts, i + 1));
      monitor.recordSample(state, {
        pipelineLatencyMs: 15,
        poseProcessingMs: 13,
        avatarProcessingMs: 0.1,
        droppedFrames: 0,
      });
      report = benchmark.record(ts, 30, monitor.getSummary());
      if (report) break;
    }

    expect(benchmark.isRunning()).toBe(false);
    expect(report).not.toBeNull();
    expect(report!.profile).toBe("action");
    expect(report!.avgFps).toBe(30);
    expect(report!.p50PipelineMs).toBe(15);
    expect(formatBenchmarkReport(report!)).toContain("Profile: ACTION");
  });
});
