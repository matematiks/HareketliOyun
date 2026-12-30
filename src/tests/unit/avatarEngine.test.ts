import { describe, expect, it, vi } from "vitest";
import { AvatarEngine } from "../../avatar/AvatarEngine.ts";
import { AvatarPoseMapper } from "../../avatar/AvatarPoseMapper.ts";
import { MotionEngine } from "../../human/MotionEngine.ts";
import type {
  ContinuousMotionState,
  MotionPoseInput,
  MotionRawLandmark,
} from "../../human/MotionOutputAPI.ts";
import { POSE_LANDMARK_NAMES } from "../../human/PoseTypes.ts";

function buildMotionState(
  timestamp: number,
  options?: {
    mirrored?: boolean;
    detected?: boolean;
    status?: MotionPoseInput["status"];
    override?: (idx: number) => Partial<MotionRawLandmark>;
  }
): ContinuousMotionState {
  const engine = new MotionEngine({
    xyFilter: { minCutoff: 100, beta: 0, dCutoff: 1 },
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
          confidence: 0.92,
        };
        if (idx === 0) {
          base.x = 0.5;
          base.y = 0.2;
        } else if (idx === 11) {
          base.x = 0.62;
          base.y = 0.35;
        } else if (idx === 12) {
          base.x = 0.38;
          base.y = 0.35;
        } else if (idx === 13) {
          base.x = 0.72;
          base.y = 0.48;
        } else if (idx === 14) {
          base.x = 0.28;
          base.y = 0.48;
        } else if (idx === 15) {
          base.x = 0.78;
          base.y = 0.6;
        } else if (idx === 16) {
          base.x = 0.22;
          base.y = 0.6;
        } else if (idx === 23) {
          base.x = 0.56;
          base.y = 0.62;
        } else if (idx === 24) {
          base.x = 0.44;
          base.y = 0.62;
        } else if (idx === 25) {
          base.x = 0.58;
          base.y = 0.78;
        } else if (idx === 26) {
          base.x = 0.42;
          base.y = 0.78;
        } else if (idx === 27) {
          base.x = 0.58;
          base.y = 0.92;
        } else if (idx === 28) {
          base.x = 0.42;
          base.y = 0.92;
        }
        return options?.override ? { ...base, ...options.override(idx) } : base;
      })
    : [];

  return engine.processPoseFrame({
    timestamp,
    frameId: 1,
    mirrored: options?.mirrored ?? true,
    detected,
    status: options?.status ?? (detected ? "tracking" : "lost"),
    landmarks,
  });
}

describe("AvatarPoseMapper (Phase 4)", () => {
  it("maps ContinuousMotionState joints into canvas coordinates with anatomical left/right consistency", () => {
    const mapper = new AvatarPoseMapper();
    const state = buildMotionState(1000, { mirrored: true });
    const pose = mapper.map(state, 480, 480);

    expect(pose.trackingStatus).toBe("tracking");
    expect(pose.headCenter).not.toBeNull();
    expect(pose.headRadius).toBeGreaterThan(10);

    // In mirrored space, left_wrist x=0.78 is to the RIGHT of right_wrist x=0.22 on screen
    const leftWrist = pose.joints.left_wrist!;
    const rightWrist = pose.joints.right_wrist!;
    expect(leftWrist).toBeDefined();
    expect(rightWrist).toBeDefined();
    expect(leftWrist.x).toBeGreaterThan(rightWrist.x);
    expect(leftWrist.fresh).toBe(true);
    expect(rightWrist.fresh).toBe(true);
  });

  it("holds a temporarily lost joint briefly without jumping to (0,0), then expires cleanly after jointHoldMs", () => {
    const mapper = new AvatarPoseMapper({ jointHoldMs: 300 });
    const s1 = buildMotionState(1000);
    const p1 = mapper.map(s1, 480, 480);
    const initialWristX = p1.joints.right_wrist!.x;
    const initialWristY = p1.joints.right_wrist!.y;

    // right_wrist drops out at t=1100 (within 300ms hold window)
    const sDropped = buildMotionState(1100, {
      override: (idx) => (idx === 16 ? { confidence: 0.1 } : {}),
    });
    const pHeld = mapper.map(sDropped, 480, 480);
    expect(pHeld.joints.right_wrist).toBeDefined();
    expect(pHeld.joints.right_wrist!.fresh).toBe(false);
    expect(pHeld.joints.right_wrist!.x).toBeCloseTo(initialWristX, 1);
    expect(pHeld.joints.right_wrist!.y).toBeCloseTo(initialWristY, 1);
    expect(pHeld.joints.right_wrist!.alpha).toBeLessThan(1);
    expect(pHeld.heldJointCount).toBe(1);

    // Still dropped past jointHoldMs at t=1450 -> cleanly omitted (never jumps to 0,0)
    const sExpired = buildMotionState(1450, {
      override: (idx) => (idx === 16 ? { confidence: 0.1 } : {}),
    });
    const pExpired = mapper.map(sExpired, 480, 480);
    expect(pExpired.joints.right_wrist).toBeUndefined();
  });

  it("handles full tracking loss cleanly without snapping or crashing", () => {
    const mapper = new AvatarPoseMapper({ jointHoldMs: 300 });
    mapper.map(buildMotionState(1000), 480, 480);

    const lostState = buildMotionState(1500, { detected: false, status: "lost" });
    const lostPose = mapper.map(lostState, 480, 480);
    expect(lostPose.trackingStatus).toBe("lost");
    expect(lostPose.freshJointCount).toBe(0);
    expect(lostPose.headCenter).toBeNull();
  });
});

describe("AvatarEngine (Phase 4)", () => {
  it("renders geometric stickman strictly from ContinuousMotionState without video/MediaPipe", () => {
    const ctx = {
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
    };

    const canvas = {
      width: 480,
      height: 480,
      getContext: () => ctx,
    } as unknown as HTMLCanvasElement;

    const avatar = new AvatarEngine(canvas);
    const state = buildMotionState(1000);

    expect(() => avatar.update(state)).not.toThrow();
    expect(ctx.stroke).toHaveBeenCalled();
    expect(ctx.arc).toHaveBeenCalled();
    expect(avatar.getMode()).toBe("mirror");
    expect(avatar.getLastRenderTimeMs()).toBeGreaterThanOrEqual(0);
  });
});
