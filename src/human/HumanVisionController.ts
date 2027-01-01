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

export interface VideoFrameCallbackMetadata {
  mediaTime: number;
  presentedFrames?: number;
  presentationTime?: number;
  expectedDisplayTime?: number;
}

type VideoFrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (
    callback: (now: DOMHighResTimeStamp, metadata: VideoFrameCallbackMetadata) => void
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
  private loopErrorListeners = new Set<(message: string | null) => void>();
  private lastLoopError: string | null = null;
  private loopErrorCount = 0;
  private lastPresentedFrames: number | null = null;
  private cameraProducedFrames = 0;
  private processedFrames = 0;
  private cameraSkippedFrames = 0;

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

  public getLastLoopError(): string | null {
    return this.lastLoopError;
  }

  public getLoopErrorCount(): number {
    return this.loopErrorCount;
  }

  public clearLoopError(): void {
    this.lastLoopError = null;
    this.loopErrorCount = 0;
    this.emitLoopError();
  }

  public subscribeLoopError(listener: (message: string | null) => void): () => void {
    this.loopErrorListeners.add(listener);
    listener(this.lastLoopError);
    return () => {
      this.loopErrorListeners.delete(listener);
    };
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
      this.resetFrameCounters();
      this.clearLoopError();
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
    this.resetFrameCounters();
    this.clearLoopError();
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
    this.loopErrorListeners.clear();
  }

  /**
   * Processes one video tick (exposed for deterministic unit tests and live rVFC/rAF loop).
   * Tracks camera-produced vs processed vs skipped frames using presentedFrames metadata when available.
   */
  public handleVideoTick(
    video: HTMLVideoElement,
    callbackNowMs: number,
    metadata?: VideoFrameCallbackMetadata
  ): void {
    if (metadata && typeof metadata.presentedFrames === "number") {
      if (this.lastPresentedFrames === null) {
        this.cameraProducedFrames += 1;
      } else if (metadata.presentedFrames > this.lastPresentedFrames) {
        const delta = metadata.presentedFrames - this.lastPresentedFrames;
        this.cameraProducedFrames += delta;
        if (delta > 1) {
          this.cameraSkippedFrames += delta - 1;
        }
      }
      this.lastPresentedFrames = metadata.presentedFrames;
    } else {
      this.cameraProducedFrames += 1;
    }

    const tickStartMs = performance.now();
    const captureRefMs =
      metadata &&
      typeof metadata.presentationTime === "number" &&
      metadata.presentationTime > 0 &&
      metadata.presentationTime <= tickStartMs
        ? metadata.presentationTime
        : callbackNowMs <= tickStartMs
          ? callbackNowMs
          : tickStartMs;
    const queueDelayMs = Math.max(0, tickStartMs - captureRefMs);

    const frame = this.poseProvider.processVideoFrame(video, tickStartMs);
    if (frame) {
      this.processedFrames += 1;
      this.latestFrame = frame;
      const motionState = this.motionEngine.processPoseFrame(frame);
      this.renderCurrent();
      const renderEndMs = performance.now();
      const pipelineLatencyMs = Math.max(0, renderEndMs - captureRefMs);
      this.qualityMonitor.recordSample(motionState, {
        pipelineLatencyMs,
        queueDelayMs,
        poseProcessingMs: frame.processingTimeMs,
        avatarProcessingMs: this.avatarRenderTimeGetter(),
        droppedFrames:
          this.cameraSkippedFrames + this.poseProvider.getTelemetry().droppedFrames,
        cameraProducedFrames: this.cameraProducedFrames,
        processedFrames: this.processedFrames,
        cameraSkippedFrames: this.cameraSkippedFrames,
      });
    } else {
      this.renderCurrent();
    }
    this.emit();
  }

  private resetFrameCounters(): void {
    this.lastPresentedFrames = null;
    this.cameraProducedFrames = 0;
    this.processedFrames = 0;
    this.cameraSkippedFrames = 0;
  }

  private startLoop(video: HTMLVideoElement): void {
    this.stopLoop();
    this.running = true;
    this.loopGeneration += 1;
    const myGen = this.loopGeneration;
    this.activeVideo = video;
    const vfcVideo = video as VideoFrameCallbackVideo;

    if (typeof vfcVideo.requestVideoFrameCallback === "function") {
      const tickVfc = (now: DOMHighResTimeStamp, metadata: VideoFrameCallbackMetadata) => {
        if (!this.running || myGen !== this.loopGeneration) return;
        try {
          this.handleVideoTick(video, now, metadata);
        } catch (err) {
          this.reportLoopError(err);
        }
        if (!this.running || myGen !== this.loopGeneration) return;
        this.vfcHandle = vfcVideo.requestVideoFrameCallback!(tickVfc);
      };
      this.vfcHandle = vfcVideo.requestVideoFrameCallback(tickVfc);
    } else {
      const tickRaf = (now: DOMHighResTimeStamp) => {
        if (!this.running || myGen !== this.loopGeneration) return;
        try {
          this.handleVideoTick(video, now);
        } catch (err) {
          this.reportLoopError(err);
        }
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

  private reportLoopError(err: unknown): void {
    const detail = err instanceof Error ? err.message : String(err);
    this.loopErrorCount += 1;
    this.lastLoopError = `Frame loop error #${this.loopErrorCount}: ${detail}`;
    this.emitLoopError();
  }

  private emitLoopError(): void {
    for (const listener of this.loopErrorListeners) {
      try {
        listener(this.lastLoopError);
      } catch {
        // Guard error listeners so notification failure cannot kill frame loop
      }
    }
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
