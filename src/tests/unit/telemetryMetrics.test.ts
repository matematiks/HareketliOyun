import { describe, expect, it, vi } from "vitest";
import { HumanPoseProvider } from "../../human/HumanPoseProvider.ts";
import { HumanVisionController } from "../../human/HumanVisionController.ts";
import type { PoseLandmarkerAdapter, RawPoseLandmark } from "../../human/PoseTypes.ts";

function makePose(): RawPoseLandmark[] {
  return Array.from({ length: 33 }, () => ({
    x: 0.5,
    y: 0.5,
    z: 0,
    visibility: 0.9,
    presence: 0.95,
  }));
}

describe("Performance & Camera Drop Telemetry (Step 4)", () => {
  it("tracks cameraProducedFrames, processedFrames, cameraSkippedFrames from rVFC presentedFrames, and queueDelayMs", () => {
    const ctx = {
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      fillText: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textAlign: "left" as CanvasTextAlign,
    };
    const canvas = { width: 640, height: 480, getContext: () => ctx } as unknown as HTMLCanvasElement;
    const adapter: PoseLandmarkerAdapter = {
      detectForVideo: () => ({ landmarks: [makePose()] }),
      close: vi.fn(),
    };
    const poseProvider = new HumanPoseProvider({ mirrored: true, adapter });
    const controller = new HumanVisionController(canvas, poseProvider);
    controller.setAvatarRenderTimeGetter(() => 0.15);

    const video = {
      readyState: 2,
      videoWidth: 640,
      videoHeight: 480,
    } as unknown as HTMLVideoElement;

    const now = performance.now();
    // presentedFrames = 1 -> produced 1, processed 1, skipped 0
    controller.handleVideoTick(video, now - 4, {
      mediaTime: 0.033,
      presentedFrames: 1,
      presentationTime: now - 4,
    });
    // presentedFrames jumps 1 -> 4 -> 2 camera frames skipped between ticks!
    controller.handleVideoTick(video, now + 96, {
      mediaTime: 0.133,
      presentedFrames: 4,
      presentationTime: now - 2,
    });

    const summary = controller.getQualitySummary();
    expect(summary.cameraProducedFrames).toBe(4);
    expect(summary.processedFrames).toBe(2);
    expect(summary.cameraSkippedFrames).toBe(2);
    expect(summary.droppedFrames).toBe(2);
    expect(summary.queueDelayMs).toBeGreaterThanOrEqual(0);
    expect(summary.pipelineLatencyMs).toBeGreaterThanOrEqual(summary.queueDelayMs);

    controller.dispose();
  });

  it("catches errors in the frame loop, surfaces them cleanly, and continues scheduling subsequent frames", async () => {
    const ctx = {
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      fillText: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textAlign: "left" as CanvasTextAlign,
    };
    const canvas = { width: 640, height: 480, getContext: () => ctx } as unknown as HTMLCanvasElement;

    let callIndex = 0;
    const adapter: PoseLandmarkerAdapter = {
      detectForVideo: () => {
        callIndex += 1;
        if (callIndex === 1) {
          throw new Error("Simulated frame crash");
        }
        return { landmarks: [makePose()] };
      },
      close: vi.fn(),
    };

    const rafCallbacks: Array<(now: number) => void> = [];
    vi.stubGlobal("requestAnimationFrame", (cb: (now: number) => void) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    const poseProvider = new HumanPoseProvider({ mirrored: true, adapter });
    const controller = new HumanVisionController(canvas, poseProvider);

    const reportedErrors: Array<string | null> = [];
    controller.subscribeLoopError((err) => reportedErrors.push(err));

    const fakeStream = {
      getVideoTracks: () => [{ getSettings: () => ({ width: 640, height: 480 }), addEventListener: vi.fn(), removeEventListener: vi.fn(), stop: vi.fn() }],
      getTracks: () => [{ stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() }],
    } as unknown as MediaStream;

    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(fakeStream),
      },
    });

    const video = {
      readyState: 2,
      videoWidth: 640,
      videoHeight: 480,
      srcObject: null,
      play: vi.fn().mockResolvedValue(undefined),
      pause: vi.fn(),
    } as unknown as HTMLVideoElement;

    // Throw inside MotionEngine subscriber on frame 1 to verify loop survives uncaught subscriber/tick throws
    controller.getMotionEngine().subscribe(() => {
      if (callIndex <= 2) {
        if (callIndex === 2) {
          throw new Error("Simulated subscriber crash");
        }
      }
    });

    await controller.start(video, "640x480");
    expect(rafCallbacks.length).toBe(1);

    // Frame 1: adapter throws (handled inside PoseProvider or loop), schedules frame 2
    rafCallbacks[0]!(1000);
    expect(rafCallbacks.length).toBe(2);

    // Frame 2: subscriber throws uncaught inside handleVideoTick -> caught by tickRaf, error reported, AND frame 3 STILL scheduled!
    rafCallbacks[1]!(1033);
    expect(rafCallbacks.length).toBe(3);
    expect(controller.getLoopErrorCount()).toBe(1);
    expect(controller.getLastLoopError()).toMatch(/Simulated subscriber crash/);
    expect(reportedErrors.some((e) => e !== null && /Simulated subscriber crash/.test(e))).toBe(true);

    // Frame 3: succeeds cleanly and increments processedFrames
    rafCallbacks[2]!(1066);
    expect(rafCallbacks.length).toBe(4);
    expect(controller.getQualitySummary().processedFrames).toBeGreaterThanOrEqual(2);

    controller.dispose();
    vi.unstubAllGlobals();
  });
});
