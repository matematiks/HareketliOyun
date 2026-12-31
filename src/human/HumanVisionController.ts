import { CameraManager, type CameraStatus } from "../camera/CameraManager.ts";
import type { ResolutionPreset } from "../core/TrackingConfig.ts";
import { HumanPoseProvider } from "./HumanPoseProvider.ts";
import { MotionEngine } from "./MotionEngine.ts";
import type { ContinuousMotionState } from "./MotionOutputAPI.ts";
import type { MotionFilterProfileName } from "./MotionProfiles.ts";
import {
  MotionQualityMonitor,
  type MotionQualitySummary,
} from "./MotionQualityMonitor.ts";
import { PoseSkeletonRenderer } from "./PoseSkeletonRenderer.ts";
import type { PoseFrame, PoseTelemetry } from "./PoseTypes.ts";

type VideoFrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (
    callback: (now: DOMHighResTimeStamp, metadata: { mediaTime: number }) => void
  ) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

export type HumanTelemetryListener = (
  telemetry: PoseTelemetry,
  frame: PoseFrame | null,
  motionState: ContinuousMotionState,
  quality: MotionQualitySummary
) => void;

/**
 * Coordinates Phase 1 CameraManager + Phase 2 HumanPoseProvider + Phase 3 MotionEngine + Phase 5 QualityMonitor
 * without touching TrackingEngine.
 */
export class HumanVisionController {
  private readonly cameraManager = new CameraManager();
  private readonly poseProvider: HumanPoseProvider;
  private readonly motionEngine: MotionEngine;
  private readonly qualityMonitor = new MotionQualityMonitor(180);
  private readonly renderer: PoseSkeletonRenderer;
  private avatarRenderTimeGetter: () => number = () => 0;

  private activeVideo: HTMLVideoElement | null = null;
  private running = false;
  private loopGeneration = 0;
  private rafHandle: number | null = null;
  private vfcHandle: number | null = null;
  private disposed = false;
  private latestFrame: PoseFrame | null = null;
  private listeners = new Set<HumanTelemetryListener>();

  constructor(
    canvas: HTMLCanvasElement,
    poseProvider?: HumanPoseProvider,
    motionEngine?: MotionEngine
  ) {
    this.renderer = new PoseSkeletonRenderer(canvas);
    this.poseProvider = poseProvider ?? new HumanPoseProvider({ mirrored: true });
    this.motionEngine = motionEngine ?? new MotionEngine();

    this.cameraManager.subscribeStatus((status) => {
      if (status.connectionState === "disconnected") {
        this.stopLoop();
        this.poseProvider.resetState();
        this.motionEngine.reset();
        this.qualityMonitor.reset();
        this.latestFrame = null;
        this.renderCurrent();
        this.emit();
      }
    });
  }

  public setAvatarRenderTimeGetter(getter: () => number): void {
    this.avatarRenderTimeGetter = getter;
  }

  public setMotionProfile(profile: MotionFilterProfileName): void {
    this.motionEngine.setProfile(profile);
    this.emit();
  }

  public getMotionProfile(): MotionFilterProfileName {
    return this.motionEngine.getProfileName();
  }

  public getQualitySummary(): MotionQualitySummary {
    return this.qualityMonitor.getSummary();
  }

  public getCameraManager(): CameraManager {
    return this.cameraManager;
  }

  public getMotionEngine(): MotionEngine {
    return this.motionEngine;
  }

  public getMotionState(): ContinuousMotionState {
    return this.motionEngine.getState();
  }

  public getTelemetry(): PoseTelemetry {
    return this.poseProvider.getTelemetry();
  }

  public subscribe(listener: HumanTelemetryListener): () => void {
    this.listeners.add(listener);
    listener(
      this.poseProvider.getTelemetry(),
      this.latestFrame,
      this.motionEngine.getState(),
      this.qualityMonitor.getSummary()
    );
    return () => {
      this.listeners.delete(listener);
    };
  }

  public async initializeModel(): Promise<PoseTelemetry> {
    const tele = await this.poseProvider.initialize(true);
    this.emit();
    return tele;
  }

  public async start(
    videoEl: HTMLVideoElement,
    resolution: ResolutionPreset = "640x480"
  ): Promise<CameraStatus> {
    if (!this.poseProvider.isReady()) {
      void this.initializeModel();
    }

    const status = await this.cameraManager.start(videoEl, resolution);
    if (status.active) {
      this.poseProvider.resetState();
      this.motionEngine.reset();
      this.qualityMonitor.reset();
      this.latestFrame = null;
      this.startLoop(videoEl);
    }
    this.renderCurrent();
    this.emit();
    return status;
  }

  public stop(): void {
    this.stopLoop();
    this.cameraManager.stop();
    this.poseProvider.resetState();
    this.motionEngine.reset();
    this.qualityMonitor.reset();
    this.latestFrame = null;
    this.renderCurrent();
    this.emit();
  }

  public renderIdle(): void {
    this.renderCurrent();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.cameraManager.dispose();
    this.poseProvider.dispose();
    this.listeners.clear();
  }

  private startLoop(video: HTMLVideoElement): void {
    this.stopLoop();
    this.running = true;
    this.loopGeneration += 1;
    const myGen = this.loopGeneration;
    this.activeVideo = video;
    const vfcVideo = video as VideoFrameCallbackVideo;

    const processTick = (ts: number) => {
      if (!this.running || myGen !== this.loopGeneration) return;
      const tickStartMs = performance.now();
      const frame = this.poseProvider.processVideoFrame(video, ts);
      if (frame) {
        this.latestFrame = frame;
        const motionState = this.motionEngine.processPoseFrame(frame);
        this.renderCurrent();
        const pipelineLatencyMs = performance.now() - tickStartMs;
        this.qualityMonitor.recordSample(motionState, {
          pipelineLatencyMs,
          poseProcessingMs: frame.processingTimeMs,
          avatarProcessingMs: this.avatarRenderTimeGetter(),
          droppedFrames: this.poseProvider.getTelemetry().droppedFrames,
        });
      } else {
        this.renderCurrent();
      }
      this.emit();
    };

    if (typeof vfcVideo.requestVideoFrameCallback === "function") {
      const tickVfc = (now: DOMHighResTimeStamp) => {
        processTick(now);
        if (!this.running || myGen !== this.loopGeneration) return;
        this.vfcHandle = vfcVideo.requestVideoFrameCallback!(tickVfc);
      };
      this.vfcHandle = vfcVideo.requestVideoFrameCallback(tickVfc);
    } else {
      const tickRaf = (now: DOMHighResTimeStamp) => {
        processTick(now);
        if (!this.running || myGen !== this.loopGeneration) return;
        this.rafHandle = requestAnimationFrame(tickRaf);
      };
      this.rafHandle = requestAnimationFrame(tickRaf);
    }
  }

  private stopLoop(): void {
    this.running = false;
    this.loopGeneration += 1;
    if (this.rafHandle !== null) {
      cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }
    const vfcVideo = this.activeVideo as VideoFrameCallbackVideo | null;
    if (
      this.vfcHandle !== null &&
      vfcVideo &&
      typeof vfcVideo.cancelVideoFrameCallback === "function"
    ) {
      vfcVideo.cancelVideoFrameCallback(this.vfcHandle);
    }
    this.vfcHandle = null;
    this.activeVideo = null;
  }

  private renderCurrent(): void {
    this.renderer.render(
      this.latestFrame,
      this.poseProvider.getTelemetry(),
      this.cameraManager.getVideoElement()
    );
  }

  private emit(): void {
    const tele = this.poseProvider.getTelemetry();
    const motion = this.motionEngine.getState();
    const quality = this.qualityMonitor.getSummary();
    for (const listener of this.listeners) {
      listener(tele, this.latestFrame, motion, quality);
    }
  }
}
