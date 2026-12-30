import { describe, expect, it, vi } from "vitest";
import { HumanPoseProvider } from "../../human/HumanPoseProvider.ts";
import { PoseSkeletonRenderer } from "../../human/PoseSkeletonRenderer.ts";
import { PoseStateMachine } from "../../human/PoseStateMachine.ts";
import {
  POSE_LANDMARK_NAMES,
  type PoseLandmarkerAdapter,
  type RawPoseLandmark,
} from "../../human/PoseTypes.ts";

function make33Landmarks(overrideFn?: (idx: number) => Partial<RawPoseLandmark>): RawPoseLandmark[] {
  return Array.from({ length: 33 }, (_, idx) => {
    const base: RawPoseLandmark = {
      x: 0.4 + (idx % 5) * 0.05,
      y: 0.2 + Math.floor(idx / 5) * 0.1,
      z: -0.1,
      visibility: 0.92,
      presence: 0.95,
    };
    return overrideFn ? { ...base, ...overrideFn(idx) } : base;
  });
}

function createMockVideo(): HTMLVideoElement {
  return {
    readyState: 2,
    videoWidth: 640,
    videoHeight: 480,
  } as unknown as HTMLVideoElement;
}

describe("PoseStateMachine", () => {
  it("transitions initializing -> tracking -> lost -> reacquiring -> tracking deterministically", () => {
    const sm = new PoseStateMachine({ lostFrameThreshold: 3, reacquireFrameThreshold: 2 });
    expect(sm.getStatus()).toBe("initializing");

    expect(sm.update(true, 100)).toBe("tracking");
    // 1 or 2 missed frames remain tracking (grace window)
    expect(sm.update(false, 133)).toBe("tracking");
    expect(sm.update(false, 166)).toBe("tracking");
    // 3rd missed frame -> lost
    expect(sm.update(false, 200)).toBe("lost");
    expect(sm.getLostDurationMs(500)).toBe(300);

    // 1st valid frame -> reacquiring, 2nd valid frame -> tracking
    expect(sm.update(true, 533)).toBe("reacquiring");
    expect(sm.update(true, 566)).toBe("tracking");
    expect(sm.getLostDurationMs(600)).toBeNull();
  });
});

describe("HumanPoseProvider (Phase 2)", () => {
  it("produces 33 landmarks with mirrored X while preserving anatomical left/right labels", () => {
    const raw = make33Landmarks((idx) => {
      if (idx === 15) return { x: 0.2, y: 0.5, visibility: 0.9 }; // left_wrist
      if (idx === 16) return { x: 0.8, y: 0.5, visibility: 0.9 }; // right_wrist
      return {};
    });

    const adapter: PoseLandmarkerAdapter = {
      detectForVideo: vi.fn().mockReturnValue({ landmarks: [raw] }),
      close: vi.fn(),
    };

    const provider = new HumanPoseProvider({ mirrored: true, adapter });
    const frame = provider.processVideoFrame(createMockVideo(), 1000);

    expect(frame).not.toBeNull();
    expect(frame!.detected).toBe(true);
    expect(frame!.status).toBe("tracking");
    expect(frame!.landmarks).toHaveLength(33);

    const leftWrist = frame!.landmarks[15]!;
    const rightWrist = frame!.landmarks[16]!;
    expect(leftWrist.name).toBe(POSE_LANDMARK_NAMES[15]);
    expect(leftWrist.name).toBe("left_wrist");
    expect(leftWrist.x).toBeCloseTo(0.8, 4); // 1 - 0.2

    expect(rightWrist.name).toBe("right_wrist");
    expect(rightWrist.x).toBeCloseTo(0.2, 4); // 1 - 0.8
  });

  it("enforces in-flight frame lock and increments droppedFrames on re-entrant calls", () => {
    const raw = make33Landmarks();
    let provider!: HumanPoseProvider;
    let reentrantResult: ReturnType<HumanPoseProvider["processVideoFrame"]> = null;

    const adapter: PoseLandmarkerAdapter = {
      detectForVideo: vi.fn(() => {
        // Simulate re-entrant frame arrival while inference is still running
        reentrantResult = provider.processVideoFrame(createMockVideo(), 1016);
        return { landmarks: [raw] };
      }),
      close: vi.fn(),
    };

    provider = new HumanPoseProvider({ adapter });
    const first = provider.processVideoFrame(createMockVideo(), 1000);

    expect(first).not.toBeNull();
    expect(reentrantResult).toBeNull();
    expect(adapter.detectForVideo).toHaveBeenCalledTimes(1);
    expect(provider.getTelemetry().droppedFrames).toBe(1);
  });

  it("enforces strictly monotonic timestamps and tracks lost/reacquiring states + telemetry", () => {
    const raw = make33Landmarks();
    const detectForVideo = vi
      .fn()
      .mockReturnValueOnce({ landmarks: [raw] })
      .mockReturnValueOnce({ landmarks: [raw] })
      .mockReturnValueOnce({ landmarks: [] })
      .mockReturnValueOnce({ landmarks: [] })
      .mockReturnValueOnce({ landmarks: [] })
      .mockReturnValueOnce({ landmarks: [raw] })
      .mockReturnValueOnce({ landmarks: [raw] });

    const adapter: PoseLandmarkerAdapter = {
      detectForVideo,
      close: vi.fn(),
    };

    const provider = new HumanPoseProvider({ adapter });
    const video = createMockVideo();

    // Non-increasing timestamp (1000 then 1000) must be clamped strictly increasing
    const f1 = provider.processVideoFrame(video, 1000);
    const f2 = provider.processVideoFrame(video, 1000);
    expect(f1!.timestamp).toBe(1000);
    expect(f2!.timestamp).toBeGreaterThan(f1!.timestamp);

    // 3 empty frames -> lost
    provider.processVideoFrame(video, 1033);
    provider.processVideoFrame(video, 1066);
    const fLost = provider.processVideoFrame(video, 1100);
    expect(fLost!.status).toBe("lost");
    expect(fLost!.detected).toBe(false);

    // 2 valid frames -> reacquiring -> tracking
    const fReacq = provider.processVideoFrame(video, 1133);
    expect(fReacq!.status).toBe("reacquiring");
    const fTracked = provider.processVideoFrame(video, 1166);
    expect(fTracked!.status).toBe("tracking");

    const tele = provider.getTelemetry();
    expect(tele.landmarkCount).toBe(33);
    expect(tele.averageVisibility).toBeCloseTo(0.92, 2);
    expect(tele.processingTimeMs).toBeGreaterThanOrEqual(0);
  });

  it("dispose() closes adapter idempotently", () => {
    const adapter: PoseLandmarkerAdapter = {
      detectForVideo: vi.fn().mockReturnValue({ landmarks: [] }),
      close: vi.fn(),
    };
    const provider = new HumanPoseProvider({ adapter });
    provider.dispose();
    provider.dispose();
    expect(adapter.close).toHaveBeenCalledOnce();
    expect(provider.getTelemetry().status).toBe("idle");
  });
});

describe("PoseSkeletonRenderer", () => {
  it("renders mirrored video and 2D skeleton without throwing", () => {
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

    const canvas = {
      width: 640,
      height: 480,
      getContext: () => ctx,
    } as unknown as HTMLCanvasElement;

    const renderer = new PoseSkeletonRenderer(canvas);
    const provider = new HumanPoseProvider({
      adapter: {
        detectForVideo: () => ({ landmarks: [make33Landmarks()] }),
        close: () => {},
      },
    });
    const poseFrame = provider.processVideoFrame(createMockVideo(), 1000)!;

    expect(() =>
      renderer.render(poseFrame, provider.getTelemetry(), createMockVideo())
    ).not.toThrow();
    expect(ctx.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 640, 480);
    // 18 body bones + 8 hand reference bones (15->17/19/21, 17->19, 16->18/20/22, 18->20) = 26 bone segments
    expect(ctx.stroke).toHaveBeenCalledTimes(26);
    expect(ctx.arc).toHaveBeenCalledTimes(33);
  });
});
