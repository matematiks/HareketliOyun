import { describe, expect, it } from "vitest";
import { MotionEngine } from "../../human/MotionEngine.ts";
import {
  MOTION_API_VERSION,
  type MotionPoseInput,
  type MotionRawLandmark,
} from "../../human/MotionOutputAPI.ts";
import { POSE_LANDMARK_NAMES } from "../../human/PoseTypes.ts";

function makePoseInput(
  timestamp: number,
  frameId: number,
  options?: {
    mirrored?: boolean;
    detected?: boolean;
    status?: MotionPoseInput["status"];
    override?: (idx: number) => Partial<MotionRawLandmark>;
  }
): MotionPoseInput {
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
        } else if (idx === 15) {
          base.x = 0.72;
          base.y = 0.45;
        } else if (idx === 16) {
          base.x = 0.28;
          base.y = 0.45;
        }
        return options?.override ? { ...base, ...options.override(idx) } : base;
      })
    : [];

  return {
    timestamp,
    frameId,
    mirrored: options?.mirrored ?? true,
    detected,
    status: options?.status ?? (detected ? "tracking" : "lost"),
    landmarks,
  };
}

describe("MotionEngine (Phase 3)", () => {
  it("outputs ContinuousMotionState v0.1 with all 33 fixed joints, coordinateSpace metadata, and bodyCenter/bodyScale", () => {
    const engine = new MotionEngine();
    const state = engine.processPoseFrame(makePoseInput(1000, 1));

    expect(state.apiVersion).toBe(MOTION_API_VERSION);
    expect(state.playerId).toBe("player-1");
    expect(state.timestamp).toBe(1000);
    expect(state.orderedJoints).toHaveLength(33);
    expect(state.validJointCount).toBe(33);
    expect(state.coordinateSpace).toEqual({
      origin: "top-left",
      xRange: [0, 1],
      yRange: [0, 1],
      zSemantics: "hip-relative-depth",
      velocityUnit: "normalized-units-per-second",
      timestampSource: "performance.now-ms",
      mirrored: true,
      aspectRatio: expect.closeTo(4 / 3, 4),
    });

    // Check anatomical names & indices stay fixed
    expect(state.joints.left_wrist.index).toBe(15);
    expect(state.joints.right_wrist.index).toBe(16);
    expect(state.joints.left_wrist.position?.x).toBeCloseTo(0.72, 3);
    expect(state.joints.right_wrist.position?.x).toBeCloseTo(0.28, 3);

    // Body center from hips (0.56+0.44)/2 = 0.5, y=0.6; torso height = 0.25
    expect(state.bodyCenter).not.toBeNull();
    expect(state.bodyCenter!.x).toBeCloseTo(0.5, 3);
    expect(state.bodyCenter!.y).toBeCloseTo(0.6, 3);
    expect(state.bodyScale).toBeCloseTo(0.25, 2);
  });

  it("marks low-confidence or non-finite landmarks as invalid with null position and velocity (never 0,0,0)", () => {
    const engine = new MotionEngine({ minLandmarkConfidence: 0.4 });
    const state = engine.processPoseFrame(
      makePoseInput(1000, 1, {
        override: (idx) => {
          if (idx === 15) return { x: 0.7, y: 0.4, confidence: 0.2 }; // below threshold
          if (idx === 16) return { x: Number.NaN, y: 0.4, confidence: 0.9 }; // non-finite
          return {};
        },
      })
    );

    expect(state.validJointCount).toBe(31);
    expect(state.joints.left_wrist.valid).toBe(false);
    expect(state.joints.left_wrist.position).toBeNull();
    expect(state.joints.left_wrist.velocity).toBeNull();

    expect(state.joints.right_wrist.valid).toBe(false);
    expect(state.joints.right_wrist.position).toBeNull();
    expect(state.joints.right_wrist.velocity).toBeNull();
  });

  it("applies per-joint OneEuroFilter to damp stationary jitter while tracking real motion", () => {
    const engine = new MotionEngine();
    const s1 = engine.processPoseFrame(
      makePoseInput(1000, 1, {
        override: (idx) => (idx === 16 ? { x: 0.3, y: 0.5 } : {}),
      })
    );
    // Small stationary jitter ±0.015 on right_wrist
    const s2 = engine.processPoseFrame(
      makePoseInput(1016, 2, {
        override: (idx) => (idx === 16 ? { x: 0.315, y: 0.5 } : {}),
      })
    );
    const s3 = engine.processPoseFrame(
      makePoseInput(1032, 3, {
        override: (idx) => (idx === 16 ? { x: 0.285, y: 0.5 } : {}),
      })
    );

    expect(s1.joints.right_wrist.position!.x).toBeCloseTo(0.3, 4);
    expect(Math.abs(s2.joints.right_wrist.position!.x - 0.3)).toBeLessThan(0.01);
    expect(Math.abs(s3.joints.right_wrist.position!.x - 0.3)).toBeLessThan(0.01);

    // Large fast movement should respond promptly
    const s4 = engine.processPoseFrame(
      makePoseInput(1048, 4, {
        override: (idx) => (idx === 16 ? { x: 0.75, y: 0.5 } : {}),
      })
    );
    const s5 = engine.processPoseFrame(
      makePoseInput(1064, 5, {
        override: (idx) => (idx === 16 ? { x: 0.75, y: 0.5 } : {}),
      })
    );
    expect(s4.joints.right_wrist.position!.x).toBeGreaterThan(0.33);
    expect(s5.joints.right_wrist.position!.x).toBeGreaterThan(
      s4.joints.right_wrist.position!.x
    );
  });

  it("computes vx, vy, vz in normalized units/sec and resets filter/velocity after landmark loss or large dt", () => {
    const engine = new MotionEngine({
      maxValidDtMs: 250,
      velocitySmoothingAlpha: 1, // exact unsmoothed delta for deterministic verification
      xyFilter: { minCutoff: 100, beta: 0, dCutoff: 1 }, // near-passthrough filter for speed math check
      zFilter: { minCutoff: 100, beta: 0, dCutoff: 1 },
    });

    engine.processPoseFrame(
      makePoseInput(1000, 1, {
        override: (idx) => (idx === 16 ? { x: 0.2, y: 0.4, z: -0.1 } : {}),
      })
    );

    // +0.1 in X, -0.05 in Y, +0.02 in Z over 100ms (0.1s) => vx=1.0, vy=-0.5, vz=0.2
    const s2 = engine.processPoseFrame(
      makePoseInput(1100, 2, {
        override: (idx) => (idx === 16 ? { x: 0.3, y: 0.35, z: -0.08 } : {}),
      })
    );
    expect(s2.joints.right_wrist.velocity!.vx).toBeCloseTo(1.0, 1);
    expect(s2.joints.right_wrist.velocity!.vy).toBeCloseTo(-0.5, 1);
    expect(s2.joints.right_wrist.velocity!.vz).toBeCloseTo(0.2, 1);

    // Landmark disappears for 1 frame -> invalid & null
    const sLost = engine.processPoseFrame(
      makePoseInput(1133, 3, {
        override: (idx) => (idx === 16 ? { confidence: 0.1 } : {}),
      })
    );
    expect(sLost.joints.right_wrist.valid).toBe(false);
    expect(sLost.joints.right_wrist.position).toBeNull();
    expect(sLost.joints.right_wrist.velocity).toBeNull();

    // Landmark reappears far away at x=0.8 -> filter MUST reset to 0.8 immediately and velocity MUST be 0 (no spike)
    const sReappear = engine.processPoseFrame(
      makePoseInput(1166, 4, {
        override: (idx) => (idx === 16 ? { x: 0.8, y: 0.2, z: -0.2 } : {}),
      })
    );
    expect(sReappear.joints.right_wrist.valid).toBe(true);
    expect(sReappear.joints.right_wrist.position!.x).toBeCloseTo(0.8, 3);
    expect(sReappear.joints.right_wrist.velocity).toEqual({ vx: 0, vy: 0, vz: 0 });

    // Low FPS / huge time gap (> maxValidDtMs = 250ms) -> filter resets and zero velocity spike
    const sGap = engine.processPoseFrame(
      makePoseInput(2000, 5, {
        override: (idx) => (idx === 16 ? { x: 0.1, y: 0.8, z: 0.1 } : {}),
      })
    );
    expect(sGap.joints.right_wrist.position!.x).toBeCloseTo(0.1, 3);
    expect(sGap.joints.right_wrist.velocity).toEqual({ vx: 0, vy: 0, vz: 0 });
  });

  it("enforces strictly monotonic timestamps on duplicate/out-of-order inputs without NaN velocity", () => {
    const engine = new MotionEngine();
    const s1 = engine.processPoseFrame(makePoseInput(1000, 1));
    const s2 = engine.processPoseFrame(makePoseInput(1000, 2)); // duplicate ts
    const s3 = engine.processPoseFrame(makePoseInput(950, 3)); // backwards ts

    expect(s2.timestamp).toBeGreaterThan(s1.timestamp);
    expect(s3.timestamp).toBeGreaterThan(s2.timestamp);

    const vel = s3.joints.right_wrist.velocity!;
    expect(Number.isFinite(vel.vx)).toBe(true);
    expect(Number.isFinite(vel.vy)).toBe(true);
    expect(Number.isFinite(vel.vz)).toBe(true);
    expect(vel).toEqual({ vx: 0, vy: 0, vz: 0 });
  });

  it("handles full pose loss cleanly with null bodyCenter and null bodyScale", () => {
    const engine = new MotionEngine();
    engine.processPoseFrame(makePoseInput(1000, 1));

    const lostState = engine.processPoseFrame(
      makePoseInput(1100, 2, { detected: false, status: "lost" })
    );
    expect(lostState.trackingStatus).toBe("lost");
    expect(lostState.validJointCount).toBe(0);
    expect(lostState.bodyCenter).toBeNull();
    expect(lostState.bodyScale).toBeNull();
    expect(lostState.orderedJoints.every((j) => !j.valid && j.position === null)).toBe(true);
  });
});
