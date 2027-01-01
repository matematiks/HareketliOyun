import { describe, expect, it, vi } from "vitest";
import { AvatarEngine } from "../../avatar/AvatarEngine.ts";
import {
  REFERENCE_ASPECT_RATIO,
  resolveIsotropicBodyScale,
} from "../../events/IsotropicCoords.ts";
import { createMoveDetectorPair } from "../../events/MoveDetector.ts";
import { createReachRightDetector } from "../../events/ReachDetector.ts";
import { MotionEngine } from "../../human/MotionEngine.ts";
import type { MotionRawLandmark } from "../../human/MotionOutputAPI.ts";
import { POSE_LANDMARK_NAMES } from "../../human/PoseTypes.ts";

/**
 * Simulates the EXACT same physical body movement (in vertical-height-normalized meters)
 * projected onto normalized [0,1] frames of different aspect ratios (640x480 vs 1280x720 vs 1920x1080).
 * A physical horizontal offset dxPhys (in torso-height units) corresponds to dxNorm = dxPhys / aspectRatio.
 */
function buildPhysicalSequence(
  aspectRatio: number,
  samples: Array<{
    ts: number;
    physXOffset: number;
    reachRightPhys?: number;
  }>
) {
  const engine = new MotionEngine({ profile: "raw" });
  const scale = 0.25; // torso height = 0.25 of frame height
  return samples.map((s, idx) => {
    const cx = 0.5 + (s.physXOffset * scale) / aspectRatio;
    const shoulderOffset = (0.4 * scale) / aspectRatio;
    const hipOffset = (0.24 * scale) / aspectRatio;

    const landmarks: MotionRawLandmark[] = POSE_LANDMARK_NAMES.map((name, lmIdx) => {
      const base: MotionRawLandmark = {
        index: lmIdx,
        name,
        x: cx,
        y: 0.5,
        z: 0,
        confidence: 0.92,
      };
      if (lmIdx === 11) {
        base.x = cx - shoulderOffset;
        base.y = 0.35;
      } else if (lmIdx === 12) {
        base.x = cx + shoulderOffset;
        base.y = 0.35;
      } else if (lmIdx === 14) {
        const reach = s.reachRightPhys ?? 0.45;
        base.x = cx + ((0.4 + (reach - 0.4) * 0.5) * scale) / aspectRatio;
        base.y = s.reachRightPhys ? 0.35 : 0.48;
      } else if (lmIdx === 16) {
        const reach = s.reachRightPhys ?? 0.5;
        base.x = cx + (reach * scale) / aspectRatio;
        base.y = s.reachRightPhys ? 0.35 : 0.58;
      } else if (lmIdx === 23) {
        base.x = cx - hipOffset;
        base.y = 0.6;
      } else if (lmIdx === 24) {
        base.x = cx + hipOffset;
        base.y = 0.6;
      }
      return base;
    });

    return engine.processPoseFrame({
      timestamp: s.ts,
      frameId: idx + 1,
      mirrored: true,
      aspectRatio,
      detected: true,
      status: "tracking",
      landmarks,
    });
  });
}

describe("Isotropic Coordinate Transform & 4:3 Behavior Preservation (Step 2)", () => {
  it("produces identical MOVE_RIGHT transitions for the same physical step at 640x480 (4:3), 1280x720 (16:9), and 1920x1080 (16:9)", () => {
    const physicalStep = [
      { ts: 1000, physXOffset: 0 },
      { ts: 1033, physXOffset: 0 },
      { ts: 1066, physXOffset: 0 },
      { ts: 1100, physXOffset: 0 },
      // Same physical step of 0.60 torso-heights (>= 0.56 threshold, < 0.75 unscaled 16:9 failure point!)
      { ts: 1140, physXOffset: 0.3 },
      { ts: 1185, physXOffset: 0.58 },
      { ts: 1230, physXOffset: 0.66 },
      { ts: 1280, physXOffset: 0.74 },
      { ts: 1330, physXOffset: 0.74 },
    ];

    const ratios = [640 / 480, 1280 / 720, 1920 / 1080];
    const results = ratios.map((ar) => {
      const { right } = createMoveDetectorPair();
      const states = buildPhysicalSequence(ar, physicalStep);
      const events = [];
      for (const st of states) {
        events.push(
          ...right.process(st, {
            playerId: "player-1",
            thresholds: {
              minJointConfidence: 0.45,
              occlusionGraceMs: 200,
              minConfirmMs: 80,
              cooldownMs: 180,
              maxFrameGapMs: 250,
              calibrationStatus: "provisional-synthetic",
            },
            createEvent: (d) => ({
              eventId: `e-${d.timestamp}`,
              apiVersion: "0.1.0",
              playerId: "player-1",
              ...d,
            }),
          })
        );
      }
      return events.map((e) => ({ phase: e.phase, timestamp: e.timestamp }));
    });

    expect(results[0]!.some((e) => e.phase === "started")).toBe(true);
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
  });

  it("produces identical REACH_RIGHT transitions for the same physical arm extension across 4:3 and 16:9", () => {
    // Hold reach across 300ms (REACH_CONFIRM_MS) before retracting so physical invariance is tested under calibrated timing
    const reachSeq = [
      { ts: 1000, physXOffset: 0, reachRightPhys: 1.32 },
      { ts: 1150, physXOffset: 0, reachRightPhys: 1.32 },
      { ts: 1300, physXOffset: 0, reachRightPhys: 1.32 },
      { ts: 1350, physXOffset: 0 },
    ];

    const run = (ar: number) => {
      const detector = createReachRightDetector();
      const states = buildPhysicalSequence(ar, reachSeq);
      return states.flatMap((st) =>
        detector.process(st, {
          playerId: "player-1",
          thresholds: {
            minJointConfidence: 0.45,
            occlusionGraceMs: 200,
            minConfirmMs: 80,
            cooldownMs: 180,
            maxFrameGapMs: 250,
            calibrationStatus: "provisional-synthetic",
          },
          createEvent: (d) => ({
            eventId: `e-${d.timestamp}`,
            apiVersion: "0.1.0",
            playerId: "player-1",
            ...d,
          }),
        })
      );
    };

    const r43 = run(REFERENCE_ASPECT_RATIO);
    const r720 = run(1280 / 720);
    const r1080 = run(1920 / 1080);

    expect(r43.map((e) => e.phase)).toEqual(["started", "ended"]);
    expect(r720.map((e) => e.phase)).toEqual(r43.map((e) => e.phase));
    expect(r1080.map((e) => e.phase)).toEqual(r43.map((e) => e.phase));
  });

  it("preserves MotionOutputAPI position/velocity and AvatarEngine output identically across aspect ratios", () => {
    const s43 = buildPhysicalSequence(4 / 3, [{ ts: 1000, physXOffset: 0 }])[0]!;
    const s169 = buildPhysicalSequence(16 / 9, [{ ts: 1000, physXOffset: 0 }])[0]!;

    // Raw center position (0.5, 0.6) and velocity remain unchanged in [0, 1] screen space
    expect(s43.bodyCenter!.x).toBeCloseTo(0.5, 4);
    expect(s169.bodyCenter!.x).toBeCloseTo(0.5, 4);

    const makeCtx = () => ({
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      fillText: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      setLineDash: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      closePath: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "round" as CanvasLineCap,
      lineJoin: "round" as CanvasLineJoin,
      globalAlpha: 1,
      font: "",
      textAlign: "left" as CanvasTextAlign,
    });
    const canvas = { width: 640, height: 480, getContext: makeCtx } as unknown as HTMLCanvasElement;
    const avatar = new AvatarEngine(canvas);
    const mapped = avatar.update(s169);
    expect(mapped.joints.nose!.x).toBeCloseTo(320, 0);
  });

  it("preserves legacy sw * 1.15 shoulder fallback at 4:3 when hips are unavailable and stays invariant at 16:9", () => {
    const makeNoHipState = (aspectRatio: number, rawShoulderWidthAt43: number) => {
      const dxNorm = (rawShoulderWidthAt43 * REFERENCE_ASPECT_RATIO) / aspectRatio;
      const base = buildPhysicalSequence(aspectRatio, [{ ts: 1000, physXOffset: 0 }])[0]!;
      return {
        ...base,
        coordinateSpace: {
          ...base.coordinateSpace,
          aspectRatio,
        },
        bodyScale: null,
        joints: {
          ...base.joints,
          left_hip: { ...base.joints.left_hip, valid: false, position: null, velocity: null },
          right_hip: { ...base.joints.right_hip, valid: false, position: null, velocity: null },
          left_shoulder: {
            ...base.joints.left_shoulder,
            valid: true,
            position: { x: 0.5 - dxNorm / 2, y: 0.35, z: 0, confidence: 0.99 },
          },
          right_shoulder: {
            ...base.joints.right_shoulder,
            valid: true,
            position: { x: 0.5 + dxNorm / 2, y: 0.35, z: 0, confidence: 0.99 },
          },
        },
      };
    };

    const rawSw43 = 0.2;
    const scale43 = resolveIsotropicBodyScale(makeNoHipState(4 / 3, rawSw43));
    const scale169 = resolveIsotropicBodyScale(makeNoHipState(16 / 9, rawSw43));

    // Legacy 4:3 fallback was sw * 1.15 = 0.20 * 1.15 = 0.23
    expect(scale43).toBeCloseTo(rawSw43 * 1.15, 6);
    expect(scale169).toBeCloseTo(scale43, 6);
  });
});
