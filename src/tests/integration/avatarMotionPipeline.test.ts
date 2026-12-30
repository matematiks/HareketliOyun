import { describe, expect, it, vi } from "vitest";
import { AvatarEngine } from "../../avatar/AvatarEngine.ts";
import { HumanPoseProvider } from "../../human/HumanPoseProvider.ts";
import { MotionEngine } from "../../human/MotionEngine.ts";
import type { PoseLandmarkerAdapter, RawPoseLandmark } from "../../human/PoseTypes.ts";

function makePose(rightWristY: number, leftWristY: number): RawPoseLandmark[] {
  return Array.from({ length: 33 }, (_, idx) => {
    const base: RawPoseLandmark = {
      x: 0.5,
      y: 0.5,
      z: 0,
      visibility: 0.92,
      presence: 0.95,
    };
    if (idx === 0) return { ...base, x: 0.5, y: 0.2 };
    if (idx === 11) return { ...base, x: 0.4, y: 0.35 };
    if (idx === 12) return { ...base, x: 0.6, y: 0.35 };
    if (idx === 13) return { ...base, x: 0.32, y: 0.46 };
    if (idx === 14) return { ...base, x: 0.68, y: 0.46 };
    if (idx === 15) return { ...base, x: 0.28, y: leftWristY };
    if (idx === 16) return { ...base, x: 0.72, y: rightWristY };
    if (idx === 23) return { ...base, x: 0.44, y: 0.62 };
    if (idx === 24) return { ...base, x: 0.56, y: 0.62 };
    if (idx === 25) return { ...base, x: 0.42, y: 0.78 };
    if (idx === 26) return { ...base, x: 0.58, y: 0.78 };
    if (idx === 27) return { ...base, x: 0.42, y: 0.92 };
    if (idx === 28) return { ...base, x: 0.58, y: 0.92 };
    return base;
  });
}

describe("HumanPoseProvider -> MotionEngine -> AvatarEngine Integration (Phase 4)", () => {
  it("drives stickman avatar strictly from MotionOutputAPI across motion, loss, and reacquisition", () => {
    const detectForVideo = vi
      .fn()
      .mockReturnValueOnce({ landmarks: [makePose(0.25, 0.55)] }) // right hand raised
      .mockReturnValueOnce({ landmarks: [] })
      .mockReturnValueOnce({ landmarks: [] })
      .mockReturnValueOnce({ landmarks: [] }) // lost
      .mockReturnValueOnce({ landmarks: [makePose(0.55, 0.22)] }); // reacquiring, left hand raised

    const adapter: PoseLandmarkerAdapter = {
      detectForVideo,
      close: vi.fn(),
    };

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

    const poseProvider = new HumanPoseProvider({ mirrored: true, adapter });
    const motionEngine = new MotionEngine();
    const avatarEngine = new AvatarEngine(canvas);

    motionEngine.subscribe((motionState) => {
      avatarEngine.update(motionState);
    });

    const video = {
      readyState: 2,
      videoWidth: 640,
      videoHeight: 480,
    } as unknown as HTMLVideoElement;

    // Frame 1: tracking (right hand higher than left hand)
    motionEngine.processPoseFrame(poseProvider.processVideoFrame(video, 1000)!);
    const p1 = avatarEngine.getLastMappedPose()!;
    expect(p1.trackingStatus).toBe("tracking");
    expect(p1.joints.right_wrist!.y).toBeLessThan(p1.joints.left_wrist!.y);

    // Frames 2-4: lost (past 350ms hold window)
    motionEngine.processPoseFrame(poseProvider.processVideoFrame(video, 1100)!);
    motionEngine.processPoseFrame(poseProvider.processVideoFrame(video, 1300)!);
    motionEngine.processPoseFrame(poseProvider.processVideoFrame(video, 1500)!);
    const pLost = avatarEngine.getLastMappedPose()!;
    expect(pLost.trackingStatus).toBe("lost");
    expect(pLost.freshJointCount).toBe(0);

    // Frame 5: reacquired (left hand now higher than right hand)
    motionEngine.processPoseFrame(poseProvider.processVideoFrame(video, 1600)!);
    const pReacq = avatarEngine.getLastMappedPose()!;
    expect(pReacq.trackingStatus).toBe("reacquiring");
    expect(pReacq.joints.left_wrist!.y).toBeLessThan(pReacq.joints.right_wrist!.y);

    poseProvider.dispose();
  });
});
