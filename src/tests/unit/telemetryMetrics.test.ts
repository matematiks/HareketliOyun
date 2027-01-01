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
});
