import { FilesetResolver, PoseLandmarker } from "@mediapipe/tasks-vision";
import {
  LOCAL_MEDIAPIPE_WASM_ROOT,
  LOCAL_POSE_MODEL_PATH,
  MEDIAPIPE_PINNED_VERSION,
  verifyAndResolveLocalPoseAssets,
} from "./MediaPipeAssets.ts";
import { PoseStateMachine } from "./PoseStateMachine.ts";
import {
  POSE_LANDMARK_NAMES,
  type PoseFrame,
  type PoseLandmark,
  type PoseLandmarkerAdapter,
  type PoseTelemetry,
  type RawPoseLandmark,
} from "./PoseTypes.ts";

const CORE_BODY_INDICES = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];

export interface HumanPoseProviderOptions {
  mirrored?: boolean;
  minVisibilityThreshold?: number;
  adapter?: PoseLandmarkerAdapter;
}

export type PoseListener = (frame: PoseFrame, telemetry: PoseTelemetry) => void;

/**
 * Independent Human Vision layer powered by MediaPipe PoseLandmarker (single person, 33 landmarks).
 * Enforces monotonic performance.now() timestamps, in-flight frame locking, and anatomical mirror consistency.
 */
export class HumanPoseProvider {
  private adapter: PoseLandmarkerAdapter | null;
  private readonly mirrored: boolean;
  private readonly minVisibilityThreshold: number;
  private stateMachine = new PoseStateMachine({
    lostFrameThreshold: 3,
    reacquireFrameThreshold: 2,
  });

  private initializing = false;
  private disposed = false;
  private inFlight = false;
  private frameCounter = 0;
  private lastVideoTimestamp = -Infinity;
  private backendLabel = "uninitialized";
  private errorMessage: string | null = null;
  private modelObjectUrl: string | null = null;

  private droppedFrames = 0;
  private frameTimes: number[] = [];
  private processingDurations: number[] = [];
  private fps = 0;
  private lastProcessingMs = 0;
  private p95ProcessingMs = 0;
  private lastLandmarkCount = 0;
  private lastAverageVisibility = 0;

  private listeners = new Set<PoseListener>();

  constructor(options?: HumanPoseProviderOptions) {
    this.mirrored = options?.mirrored ?? true;
    this.minVisibilityThreshold = options?.minVisibilityThreshold ?? 0.35;
    this.adapter = options?.adapter ?? null;
    if (this.adapter) {
      this.backendLabel = "Injected-Adapter";
    }
  }

  public isReady(): boolean {
    return Boolean(this.adapter) && !this.disposed;
  }

  public subscribe(listener: PoseListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public async initialize(preferGpu = true): Promise<PoseTelemetry> {
    if (this.disposed) {
      return this.getTelemetry();
    }
    if (this.adapter || this.initializing) {
      return this.getTelemetry();
    }

    this.initializing = true;
    this.errorMessage = null;

    try {
      const assets = await verifyAndResolveLocalPoseAssets(
        LOCAL_MEDIAPIPE_WASM_ROOT,
        LOCAL_POSE_MODEL_PATH
      );
      if (assets.objectUrlToRevoke) {
        this.modelObjectUrl = assets.objectUrlToRevoke;
      }

      const vision = await FilesetResolver.forVisionTasks(assets.wasmRoot);
      const delegate = preferGpu ? "GPU" : "CPU";
      try {
        this.adapter = await PoseLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: assets.modelUrl,
            delegate,
          },
          runningMode: "VIDEO",
          numPoses: 1,
          minPoseDetectionConfidence: 0.5,
          minPosePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });
        this.backendLabel = `MediaPipe ${MEDIAPIPE_PINNED_VERSION} (${delegate}, Local)`;
      } catch {
        // Fallback to CPU delegate if GPU/WebGL2 delegate fails (e.g. Safari/driver quirks)
        this.adapter = await PoseLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: assets.modelUrl,
            delegate: "CPU",
          },
          runningMode: "VIDEO",
          numPoses: 1,
          minPoseDetectionConfidence: 0.5,
          minPosePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });
        this.backendLabel = `MediaPipe ${MEDIAPIPE_PINNED_VERSION} (CPU, Local)`;
      }
      this.stateMachine.reset("initializing");
    } catch (err) {
      this.errorMessage =
        err instanceof Error ? err.message : "Failed to initialize PoseLandmarker.";
      this.backendLabel = "unavailable";
    } finally {
      this.initializing = false;
    }

    return this.getTelemetry();
  }

  public processVideoFrame(
    video: HTMLVideoElement,
    timestamp: number = performance.now()
  ): PoseFrame | null {
    if (this.disposed || !this.adapter) {
      return null;
    }
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      return null;
    }
    if (this.inFlight) {
      this.droppedFrames += 1;
      return null;
    }

    this.inFlight = true;
    const t0 = performance.now();

    // MediaPipe VIDEO mode requires strictly increasing timestamps.
    const monotonicTs =
      timestamp > this.lastVideoTimestamp
        ? timestamp
        : this.lastVideoTimestamp + 0.01;
    this.lastVideoTimestamp = monotonicTs;
    this.frameCounter += 1;

    try {
      const result = this.adapter.detectForVideo(video, monotonicTs);
      const rawPose = result.landmarks?.[0] ?? null;
      const landmarks = rawPose ? this.normalizeLandmarks(rawPose) : [];
      const avgVis = this.computeAverageVisibility(landmarks);
      const coreVis = this.computeCoreVisibility(landmarks);
      const detected =
        landmarks.length === POSE_LANDMARK_NAMES.length &&
        coreVis >= this.minVisibilityThreshold;

      const status = this.stateMachine.update(detected, monotonicTs);
      const processingTimeMs = Number((performance.now() - t0).toFixed(2));

      this.lastLandmarkCount = detected ? landmarks.length : 0;
      this.lastAverageVisibility = detected ? avgVis : 0;
      this.recordTiming(monotonicTs, processingTimeMs);

      const aspectRatio =
        video.videoWidth > 0 && video.videoHeight > 0
          ? Number((video.videoWidth / video.videoHeight).toFixed(6))
          : Number((4 / 3).toFixed(6));

      const frame: PoseFrame = {
        timestamp: monotonicTs,
        frameId: this.frameCounter,
        mirrored: this.mirrored,
        aspectRatio,
        detected,
        status,
        confidence: detected ? Number(coreVis.toFixed(3)) : 0,
        landmarks: detected ? landmarks : [],
        processingTimeMs,
      };

      const telemetry = this.getTelemetry(monotonicTs);
      for (const listener of this.listeners) {
        listener(frame, telemetry);
      }
      return frame;
    } catch (err) {
      this.errorMessage =
        err instanceof Error ? err.message : "Pose inference failed.";
      return null;
    } finally {
      this.inFlight = false;
    }
  }

  public getTelemetry(nowTimestamp: number = performance.now()): PoseTelemetry {
    return {
      status: this.disposed ? "idle" : this.stateMachine.getStatus(),
      modelReady: this.isReady(),
      backend: this.backendLabel,
      fps: this.fps,
      processingTimeMs: this.lastProcessingMs,
      p95ProcessingTimeMs: this.p95ProcessingMs,
      droppedFrames: this.droppedFrames,
      landmarkCount: this.lastLandmarkCount,
      averageVisibility: this.lastAverageVisibility,
      lostDurationMs: this.stateMachine.getLostDurationMs(nowTimestamp),
      errorMessage: this.errorMessage,
    };
  }

  public resetState(): void {
    this.stateMachine.reset("initializing");
    this.droppedFrames = 0;
    this.frameTimes = [];
    this.processingDurations = [];
    this.fps = 0;
    this.lastProcessingMs = 0;
    this.p95ProcessingMs = 0;
    this.lastLandmarkCount = 0;
    this.lastAverageVisibility = 0;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.inFlight = false;
    this.adapter?.close();
    this.adapter = null;
    if (this.modelObjectUrl && typeof URL !== "undefined") {
      URL.revokeObjectURL(this.modelObjectUrl);
      this.modelObjectUrl = null;
    }
    this.stateMachine.reset("idle");
    this.listeners.clear();
  }

  private normalizeLandmarks(raw: RawPoseLandmark[]): PoseLandmark[] {
    const count = Math.min(raw.length, POSE_LANDMARK_NAMES.length);
    const out: PoseLandmark[] = [];
    for (let i = 0; i < count; i++) {
      const lm = raw[i]!;
      const rawX = Math.max(0, Math.min(1, lm.x));
      const x = this.mirrored ? 1 - rawX : rawX;
      const y = Math.max(0, Math.min(1, lm.y));
      out.push({
        index: i,
        name: POSE_LANDMARK_NAMES[i]!,
        x,
        y,
        z: lm.z ?? 0,
        visibility: lm.visibility ?? 1,
        presence: lm.presence ?? 1,
      });
    }
    return out;
  }

  private computeAverageVisibility(landmarks: PoseLandmark[]): number {
    if (landmarks.length === 0) return 0;
    let sum = 0;
    for (const lm of landmarks) {
      sum += lm.visibility;
    }
    return Number((sum / landmarks.length).toFixed(3));
  }

  private computeCoreVisibility(landmarks: PoseLandmark[]): number {
    if (landmarks.length < POSE_LANDMARK_NAMES.length) return 0;
    let sum = 0;
    for (const idx of CORE_BODY_INDICES) {
      sum += landmarks[idx]?.visibility ?? 0;
    }
    return sum / CORE_BODY_INDICES.length;
  }

  private recordTiming(now: number, processingMs: number): void {
    this.lastProcessingMs = processingMs;
    this.processingDurations.push(processingMs);
    if (this.processingDurations.length > 90) {
      this.processingDurations.shift();
    }
    const sorted = [...this.processingDurations].sort((a, b) => a - b);
    const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
    this.p95ProcessingMs = sorted[p95Idx] ?? processingMs;

    this.frameTimes.push(now);
    const cutoff = now - 1000;
    while (this.frameTimes.length > 0 && (this.frameTimes[0] ?? 0) < cutoff) {
      this.frameTimes.shift();
    }
    this.fps = this.frameTimes.length;
  }
}
