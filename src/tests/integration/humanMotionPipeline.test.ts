import { describe, expect, it, vi } from "vitest";
import { HumanPoseProvider } from "../../human/HumanPoseProvider.ts";
import { MotionEngine } from "../../human/MotionEngine.ts";
import {
  MOTION_API_VERSION,
  type ContinuousMotionState,
} from "../../human/MotionOutputAPI.ts";
import type { PoseLandmarkerAdapter, RawPoseLandmark } from "../../human/PoseTypes.ts";

function makeRawPose(rightWristX: number): RawPoseLandmark[] {
  return Array.from({ length: 33 }, (_, idx) => {
    const base: RawPoseLandmark = {
      x: 0.5,
      y: 0.5,
      z: 0,
      visibility: 0.9,
      presence: 0.95,
    };
    if (idx === 11) return { ...base, x: 0.4, y: 0.35 }; // raw left_shoulder -> mirrored 0.6
    if (idx === 12) return { ...base, x: 0.6, y: 0.35 }; // raw right_shoulder -> mirrored 0.4
    if (idx === 23) return { ...base, x: 0.44, y: 0.6 };
    if (idx === 24) return { ...base, x: 0.56, y: 0.6 };
    if (idx === 16) return { ...base, x: rightWristX, y: 0.45 }; // raw right_wrist
    return base;
  });
}

describe("Human Pose -> MotionEngine -> MotionOutputAPI Integration (Phase 3)", () => {
  it("flows normalized mirrored landmarks through MotionEngine without MediaPipe coupling", () => {
    const detectForVideo = vi
      .fn()
      .mockReturnValueOnce({ landmarks: [makeRawPose(0.8)] }) // mirrored x = 0.2
      .mockReturnValueOnce({ landmarks: [makeRawPose(0.7)] }) // mirrored x = 0.3
      .mockReturnValueOnce({ landmarks: [] })
      .mockReturnValueOnce({ landmarks: [] })
      .mockReturnValueOnce({ landmarks: [] })
      .mockReturnValueOnce({ landmarks: [makeRawPose(0.6)] }); // mirrored x = 0.4

    const adapter: PoseLandmarkerAdapter = {
      detectForVideo,
      close: vi.fn(),
    };

    const poseProvider = new HumanPoseProvider({ mirrored: true, adapter });
    const motionEngine = new MotionEngine({
      velocitySmoothingAlpha: 1,
      xyFilter: { minCutoff: 100, beta: 0, dCutoff: 1 },
    });

    const outputs: ContinuousMotionState[] = [];
    const unsubscribe = motionEngine.subscribe((state) => {
      outputs.push(state);
    });

    const fakeVideo = {
      readyState: 2,
      videoWidth: 640,
      videoHeight: 480,
    } as unknown as HTMLVideoElement;

    const f1 = poseProvider.processVideoFrame(fakeVideo, 1000)!;
    const m1 = motionEngine.processPoseFrame(f1);
    expect(m1.apiVersion).toBe(MOTION_API_VERSION);
    expect(m1.trackingStatus).toBe("tracking");
    expect(m1.joints.right_wrist.name).toBe("right_wrist");
    expect(m1.joints.right_wrist.position!.x).toBeCloseTo(0.2, 3);

    const f2 = poseProvider.processVideoFrame(fakeVideo, 1100)!;
    const m2 = motionEngine.processPoseFrame(f2);
    expect(m2.joints.right_wrist.position!.x).toBeCloseTo(0.3, 2);
    expect(m2.joints.right_wrist.velocity!.vx).toBeCloseTo(1.0, 1);

    // 3 empty frames -> lost
    motionEngine.processPoseFrame(poseProvider.processVideoFrame(fakeVideo, 1133)!);
    motionEngine.processPoseFrame(poseProvider.processVideoFrame(fakeVideo, 1166)!);
    const mLost = motionEngine.processPoseFrame(
      poseProvider.processVideoFrame(fakeVideo, 1200)!
    );
    expect(mLost.trackingStatus).toBe("lost");
    expect(mLost.validJointCount).toBe(0);
    expect(mLost.bodyCenter).toBeNull();

    // 1 valid frame -> reacquiring, filter reset cleanly
    const mReacq = motionEngine.processPoseFrame(
      poseProvider.processVideoFrame(fakeVideo, 1233)!
    );
    expect(mReacq.trackingStatus).toBe("reacquiring");
    expect(mReacq.joints.right_wrist.position!.x).toBeCloseTo(0.4, 3);
    expect(mReacq.joints.right_wrist.velocity).toEqual({ vx: 0, vy: 0, vz: 0 });

    expect(outputs).toHaveLength(6);
    unsubscribe();
    poseProvider.dispose();
    motionEngine.reset();
  });
});
