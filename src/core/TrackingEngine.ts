import {
  CameraManager,
  type CameraDeviceInfo,
  type CameraDevicesListener,
  type CameraStatus,
  type CameraStatusListener,
} from "../camera/CameraManager.ts";
import { FrameProvider, type AcquiredFrame } from "../camera/FrameProvider.ts";
import { BboxOneEuroFilter } from "../motion/OneEuroFilter.ts";
import { CoordinateNormalizer } from "../motion/CoordinateNormalizer.ts";
import { VelocityEstimator } from "../motion/VelocityEstimator.ts";
import { EnrollmentManager } from "../recognition/EnrollmentManager.ts";
import type { ObjectProfile } from "../reidentification/ObjectProfile.ts";
import { ProfileManager } from "../reidentification/ProfileManager.ts";
import { ReIdentifier } from "../reidentification/ReIdentifier.ts";
import { ModelManager } from "../runtime/ModelManager.ts";
import { HybridTracker } from "../tracking/HybridTracker.ts";
import {
  createDefaultConfig,
  resolveEnrollmentZone,
  type TrackingConfig,
} from "./TrackingConfig.ts";
import { TrackingLifecycle } from "./TrackingLifecycle.ts";
import {
  createInitialTrackingState,
  TRACKING_API_VERSION,
  type EnrollmentFeedback,
  type NormalizedBoundingBox,
  type TelemetrySnapshot,
  type TrackingState,
} from "./TrackingState.ts";

export type TelemetryListener = (snapshot: TelemetrySnapshot) => void;

export class TrackingEngine {
  private config: TrackingConfig;
  private lifecycle = new TrackingLifecycle();
  private cameraManager = new CameraManager();
  private frameProvider: FrameProvider;
  private enrollmentManager = new EnrollmentManager();
  private hybridTracker = new HybridTracker();
  private reIdentifier = new ReIdentifier();
  private profileManager = new ProfileManager();
  private modelManager = new ModelManager();
  private bboxFilter = new BboxOneEuroFilter();
  private velocityEstimator = new VelocityEstimator();

  private activeProfile: ObjectProfile | null = null;
  private lastKnownBbox: NormalizedBoundingBox | null = null;
  private state: TrackingState = createInitialTrackingState();
  private enrollmentFeedback: EnrollmentFeedback;
  private listeners = new Set<TelemetryListener>();

  private lostAtTimestamp: number | null = null;
  private consecutiveTrackFailures = 0;
  private lastReIdMs: number | null = null;
  private currentAngleDeg = 0;
  private lastProcessedFrameAt = -Infinity;
  private isProcessingFrame = false;
  private droppedFrames = 0;
  private prevArrivalTimestamp: number | null = null;
  private fps = 0;
  private frameTimes: number[] = [];
  private processingDurations: number[] = [];
  private frameIntervals: number[] = [];
  private lastProcessingTimeMs = 0;
  private p95ProcessingTimeMs = 0;
  private lastFrameIntervalMs = 0;
  private p95FrameIntervalMs = 0;
  private lastLatencyMs = 0;
  private profileUpdateAllowed = false;
  private profileUpdateBlockReason: string | null = "No enrolled object";
  private isSimulated = false;
  private simFrameId = 0;
  private frameResolution = { width: 320, height: 240 };
  private lastVideoElement: HTMLVideoElement | null = null;
  private disposed = false;

  constructor(partialConfig?: Partial<TrackingConfig>) {
    this.config = { ...createDefaultConfig(), ...partialConfig };
    this.frameProvider = new FrameProvider(
      this.config.processingWidth,
      this.config.processingHeight
    );
    this.enrollmentFeedback = {
      phase: "IDLE",
      targetZone: this.config.enrollmentZone,
      candidateDetected: false,
      candidateBbox: null,
      progress: 0,
      sampleCount: 0,
      targetSamples: Math.max(6, Math.round(this.config.samplingDurationMs / 100)),
      imageQuality: 0,
      confidence: 0,
      message: "Start camera or simulation to begin.",
      retryGuidance: null,
    };

    this.cameraManager.subscribeStatus((status) => {
      if (status.connectionState === "disconnected") {
        this.frameProvider.stopLoop();
        this.lifecycle.reset();
        this.activeProfile = null;
        this.lastKnownBbox = null;
        this.state = createInitialTrackingState();
        this.enrollmentFeedback = {
          ...this.enrollmentFeedback,
          phase: "IDLE",
          candidateDetected: false,
          candidateBbox: null,
          progress: 0,
          sampleCount: 0,
          message: status.errorMessage ?? "Camera disconnected.",
          retryGuidance: "Reconnect or select another camera.",
        };
        this.profileUpdateAllowed = false;
        this.profileUpdateBlockReason = "Camera disconnected";
        this.emit();
      }
    });
  }

  public async initializeRuntime(): Promise<void> {
    await this.modelManager.initialize(this.config.enableEmbeddingModel);
  }

  public getConfig(): TrackingConfig {
    return { ...this.config };
  }

  public updateConfig(partial: Partial<TrackingConfig>): void {
    const next = { ...this.config, ...partial };
    if (
      partial.enrollmentZonePreset !== undefined ||
      partial.enrollmentZoneSize !== undefined
    ) {
      next.enrollmentZone = resolveEnrollmentZone(
        next.enrollmentZonePreset,
        next.enrollmentZoneSize,
        partial.enrollmentZone ?? next.enrollmentZone
      );
    }
    this.config = next;
    this.enrollmentFeedback = {
      ...this.enrollmentFeedback,
      targetZone: next.enrollmentZone,
      targetSamples: Math.max(6, Math.round(next.samplingDurationMs / 100)),
    };
    this.emit();
  }

  public subscribe(listener: TelemetryListener): () => void {
    this.listeners.add(listener);
    listener(this.getTelemetry());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getState(): TrackingState {
    return { ...this.state };
  }

  public getActiveProfile(): ObjectProfile | null {
    return this.activeProfile;
  }

  public getTelemetry(): TelemetrySnapshot {
    return {
      apiVersion: TRACKING_API_VERSION,
      state: this.getState(),
      enrollment: { ...this.enrollmentFeedback },
      fps: this.fps,
      processingTimeMs: this.lastProcessingTimeMs,
      p95ProcessingTimeMs: this.p95ProcessingTimeMs,
      frameIntervalMs: this.lastFrameIntervalMs,
      p95FrameIntervalMs: this.p95FrameIntervalMs,
      droppedFrames: this.droppedFrames,
      endToEndLatencyMs: this.lastLatencyMs,
      activeBackend: this.modelManager.getActiveBackendLabel(),
      runtimeDetails: this.modelManager.getRuntimeDetails(),
      profileUpdateAllowed: this.profileUpdateAllowed,
      profileUpdateBlockReason: this.profileUpdateBlockReason,
      isSimulated: this.isSimulated,
      frameResolution: { ...this.frameResolution },
    };
  }

  public async listCameraDevices(): Promise<CameraDeviceInfo[]> {
    return this.cameraManager.listDevices();
  }

  public getCameraStatus(): CameraStatus {
    return this.cameraManager.getStatus();
  }

  public subscribeCameraStatus(listener: CameraStatusListener): () => void {
    return this.cameraManager.subscribeStatus(listener);
  }

  public subscribeCameraDevices(listener: CameraDevicesListener): () => void {
    return this.cameraManager.subscribeDevices(listener);
  }

  public async startCamera(
    videoElement: HTMLVideoElement,
    deviceId?: string | null
  ): Promise<CameraStatus> {
    this.isSimulated = false;
    this.lastVideoElement = videoElement;
    this.frameProvider.stopLoop(this.cameraManager.getVideoElement());
    const status = await this.cameraManager.start(
      videoElement,
      this.config.cameraResolution,
      deviceId
    );

    if (status.active) {
      this.lifecycle.reset();
      this.lifecycle.transitionEnrollment("CAMERA_READY");
      this.enrollmentManager.reset(this.lifecycle);
      this.lifecycle.transitionTracking("searching");
      this.activeProfile = null;
      this.lastKnownBbox = null;
      this.bboxFilter.reset();
      this.velocityEstimator.reset();
      this.hybridTracker.reset();
      this.reIdentifier.reset();

      this.frameProvider.startLoop(videoElement, (frame) => {
        this.handleAcquiredFrame(frame);
      });
    }

    this.emit();
    return status;
  }

  public async switchCamera(deviceId: string | null): Promise<CameraStatus> {
    const videoEl =
      this.cameraManager.getVideoElement() ?? this.lastVideoElement;
    if (!videoEl) {
      return this.cameraManager.switchDevice(
        deviceId,
        this.config.cameraResolution
      );
    }
    return this.startCamera(videoEl, deviceId);
  }

  public stopCamera(): void {
    this.frameProvider.stopLoop(this.cameraManager.getVideoElement());
    this.cameraManager.stop();
    this.isSimulated = false;
    this.lifecycle.reset();
    this.activeProfile = null;
    this.lastKnownBbox = null;
    this.state = createInitialTrackingState();
    this.enrollmentFeedback = {
      ...this.enrollmentFeedback,
      phase: "IDLE",
      candidateDetected: false,
      candidateBbox: null,
      progress: 0,
      sampleCount: 0,
      message: "Camera stopped.",
      retryGuidance: null,
    };
    this.profileUpdateAllowed = false;
    this.profileUpdateBlockReason = "Camera stopped";
    this.emit();
  }

  public resetEnrollment(): void {
    this.activeProfile = null;
    this.lastKnownBbox = null;
    this.consecutiveTrackFailures = 0;
    this.lostAtTimestamp = null;
    this.lastReIdMs = null;
    this.bboxFilter.reset();
    this.velocityEstimator.reset();
    this.hybridTracker.reset();
    this.reIdentifier.reset();
    this.lifecycle.reset();
    this.lifecycle.transitionEnrollment("CAMERA_READY");
    this.enrollmentManager.reset(this.lifecycle);
    this.lifecycle.transitionTracking("searching");
    this.state = {
      ...createInitialTrackingState(),
      status: "searching",
      timestamp: performance.now(),
    };
    this.emit();
  }

  /**
   * Processes a single mirrored frame (used by live camera loop and synthetic/unit tests).
   */
  public processFrame(
    imageData: ImageData,
    timestamp: number,
    frameId: number
  ): TrackingState {
    const t0 = performance.now();
    this.isSimulated = false;
    this.frameResolution = { width: imageData.width, height: imageData.height };

    // Enrollment mode if no object is locked yet
    if (!this.activeProfile) {
      const result = this.enrollmentManager.processFrame(
        imageData,
        timestamp,
        this.config,
        this.lifecycle,
        this.modelManager.getEmbeddingExtractor()
      );
      this.enrollmentFeedback = result.feedback;

      if (result.lockedProfile) {
        this.activeProfile = result.lockedProfile;
        this.lastKnownBbox = { ...result.lockedProfile.initialBbox };
        this.hybridTracker.seedFrame(imageData);
        this.bboxFilter.reset();
        this.velocityEstimator.reset();
        this.lifecycle.transitionTracking("tracking");

        const filteredBbox = this.bboxFilter.filter(this.lastKnownBbox, timestamp);
        const center = CoordinateNormalizer.centerOf(filteredBbox);
        this.velocityEstimator.update(center.x, center.y, timestamp);

        this.state = {
          detected: true,
          status: "tracking",
          label: this.activeProfile.label,
          objectId: this.activeProfile.objectId,
          x: center.x,
          y: center.y,
          bbox: CoordinateNormalizer.normalizeBbox(filteredBbox),
          vx: 0,
          vy: 0,
          angle: 0,
          confidence: this.activeProfile.enrollmentConfidence,
          trackingQuality: 1,
          colorProfile: this.activeProfile.dominantColor,
          timestamp,
          frameId,
          trackingMethod: "enrollment-lock",
          isReacquired: false,
          ageMs: 0,
          reIdMs: null,
          activeViewId: this.activeProfile.activeViewId,
          activeViewLabel: this.activeProfile.activeViewId,
        };
      } else {
        this.lifecycle.transitionTracking("searching");
        this.state = {
          ...createInitialTrackingState(),
          status: "searching",
          bbox: result.feedback.candidateBbox,
          x: result.feedback.candidateBbox
            ? CoordinateNormalizer.centerOf(result.feedback.candidateBbox).x
            : 0.5,
          y: result.feedback.candidateBbox
            ? CoordinateNormalizer.centerOf(result.feedback.candidateBbox).y
            : 0.5,
          confidence: result.feedback.confidence,
          trackingQuality: result.feedback.imageQuality,
          timestamp,
          frameId,
          trackingMethod: "auto-enrollment",
        };
      }

      this.profileUpdateAllowed = false;
      this.profileUpdateBlockReason = "Enrolling object";
      this.recordPerformance(t0, timestamp);
      this.emit();
      return this.getState();
    }

    // Tracking / Lost / Reacquiring mode across the ENTIRE frame
    const profile = this.activeProfile;
    const currentStatus = this.lifecycle.getTrackingStatus();

    if (currentStatus === "lost" || currentStatus === "reacquiring") {
      this.profileUpdateAllowed = false;
      this.profileUpdateBlockReason = `Blocked during '${currentStatus}'`;

      const reId = this.reIdentifier.searchFullFrame(
        imageData,
        profile,
        this.lastKnownBbox,
        this.config,
        this.modelManager.getEmbeddingExtractor()
      );

      if (reId.reLocked && reId.candidate) {
        this.lifecycle.transitionTracking("tracking");
        this.consecutiveTrackFailures = 0;
        this.lastKnownBbox = reId.candidate.bbox;
        this.hybridTracker.seedFrame(imageData);
        this.bboxFilter.reset();

        const filtered = this.bboxFilter.filter(reId.candidate.bbox, timestamp);
        const normBbox = CoordinateNormalizer.normalizeBbox(filtered);
        const center = CoordinateNormalizer.centerOf(normBbox);
        const vel = this.velocityEstimator.update(center.x, center.y, timestamp);
        this.lastReIdMs =
          this.lostAtTimestamp !== null
            ? Math.max(reId.searchTimeMs, Math.round(timestamp - this.lostAtTimestamp))
            : reId.searchTimeMs;
        this.lostAtTimestamp = null;

        this.state = {
          detected: true,
          status: "tracking",
          label: profile.label,
          objectId: profile.objectId,
          x: center.x,
          y: center.y,
          bbox: normBbox,
          vx: vel.vx,
          vy: vel.vy,
          angle: 0,
          confidence: reId.candidate.confidence,
          trackingQuality: reId.candidate.quality,
          colorProfile: profile.dominantColor,
          timestamp,
          frameId,
          trackingMethod: "re-identification",
          isReacquired: true,
          ageMs: Math.max(0, Math.round(timestamp - profile.createdAt)),
          reIdMs: this.lastReIdMs,
          activeViewId: reId.candidate.matchedViewId ?? profile.activeViewId,
          activeViewLabel: reId.candidate.matchedViewId ?? profile.activeViewId,
        };
      } else {
        if (reId.found) {
          this.lifecycle.transitionTracking("reacquiring");
        } else {
          this.lifecycle.transitionTracking("lost");
        }
        this.state = {
          detected: false,
          status: this.lifecycle.getTrackingStatus(),
          label: profile.label,
          objectId: profile.objectId,
          x: this.state.x,
          y: this.state.y,
          bbox: null,
          vx: 0,
          vy: 0,
          angle: null,
          confidence: reId.candidate?.confidence ?? 0,
          trackingQuality: 0,
          colorProfile: profile.dominantColor,
          timestamp,
          frameId,
          trackingMethod: "full-frame-reid",
          isReacquired: false,
          ageMs: Math.max(0, Math.round(timestamp - profile.createdAt)),
          reIdMs: this.lastReIdMs,
        };
      }

      this.recordPerformance(t0, timestamp);
      this.emit();
      return this.getState();
    }

    // Normal local tracking
    const trackResult = this.hybridTracker.track(
      imageData,
      this.lastKnownBbox ?? profile.initialBbox,
      profile,
      this.config,
      this.modelManager.getEmbeddingExtractor()
    );

    if (!trackResult.success) {
      this.consecutiveTrackFailures += 1;
      if (this.consecutiveTrackFailures >= 2) {
        this.lifecycle.transitionTracking("lost");
        this.lostAtTimestamp = timestamp;
        this.reIdentifier.reset();
        this.profileUpdateAllowed = false;
        this.profileUpdateBlockReason = "Blocked: object lost";

        this.state = {
          detected: false,
          status: "lost",
          label: profile.label,
          objectId: profile.objectId,
          x: this.state.x,
          y: this.state.y,
          bbox: null,
          vx: 0,
          vy: 0,
          angle: null,
          confidence: trackResult.confidence,
          trackingQuality: trackResult.trackingQuality,
          colorProfile: profile.dominantColor,
          timestamp,
          frameId,
          trackingMethod: trackResult.trackingMethod,
          isReacquired: false,
          ageMs: Math.max(0, Math.round(timestamp - profile.createdAt)),
          reIdMs: this.lastReIdMs,
        };

        this.recordPerformance(t0, timestamp);
        this.emit();
        return this.getState();
      }
    } else {
      this.consecutiveTrackFailures = 0;
      this.lastKnownBbox = trackResult.bbox;
    }

    const filteredBbox = this.bboxFilter.filter(
      this.lastKnownBbox ?? trackResult.bbox,
      timestamp
    );
    const normBbox = CoordinateNormalizer.normalizeBbox(filteredBbox);
    const center = CoordinateNormalizer.centerOf(normBbox);
    const vel = this.velocityEstimator.update(center.x, center.y, timestamp);

    // Online profile update safety gate
    const updateDecision = this.profileManager.maybeUpdateProfile(
      profile,
      imageData,
      normBbox,
      "tracking",
      trackResult.confidence,
      trackResult.trackingQuality,
      timestamp,
      this.config,
      this.modelManager.getEmbeddingExtractor()
    );
    this.profileUpdateAllowed = updateDecision.allowed;
    this.profileUpdateBlockReason = updateDecision.reason;

    if (trackResult.success) {
      this.currentAngleDeg =
        ((((this.currentAngleDeg + trackResult.angleDeltaDeg + 180) % 360) + 360) %
          360) -
        180;
    }

    this.state = {
      detected: true,
      status: "tracking",
      label: profile.label,
      objectId: profile.objectId,
      x: center.x,
      y: center.y,
      bbox: normBbox,
      vx: vel.vx,
      vy: vel.vy,
      angle: Number(this.currentAngleDeg.toFixed(1)),
      confidence: trackResult.confidence,
      trackingQuality: trackResult.trackingQuality,
      colorProfile: profile.dominantColor,
      timestamp,
      frameId,
      trackingMethod: trackResult.trackingMethod,
      isReacquired: false,
      ageMs: Math.max(0, Math.round(timestamp - profile.createdAt)),
      reIdMs: this.lastReIdMs,
      activeViewId: trackResult.activeViewId,
      activeViewLabel: trackResult.activeViewLabel,
    };

    this.recordPerformance(t0, timestamp);
    this.emit();
    return this.getState();
  }

  /**
   * Mouse/touch simulation mode when camera access is unavailable.
   * Explicitly marked as simulated so it is never confused with real camera CV performance.
   */
  public stepSimulation(
    xNorm: number,
    yNorm: number,
    active: boolean,
    timestamp = performance.now()
  ): TrackingState {
    const t0 = performance.now();
    this.isSimulated = true;
    this.simFrameId += 1;

    if (!active) {
      this.state = {
        ...createInitialTrackingState(),
        status: "lost",
        label: "Simulated Object",
        objectId: "sim_obj_1",
        timestamp,
        frameId: this.simFrameId,
        trackingMethod: "simulation-pointer",
      };
      this.profileUpdateAllowed = false;
      this.profileUpdateBlockReason = "Simulation: pointer inactive";
      this.recordPerformance(t0, timestamp);
      this.emit();
      return this.getState();
    }

    const w = 0.16;
    const h = 0.2;
    const rawBbox = CoordinateNormalizer.normalizeBbox({
      x: xNorm - w / 2,
      y: yNorm - h / 2,
      width: w,
      height: h,
    });
    const filtered = this.bboxFilter.filter(rawBbox, timestamp);
    const normBbox = CoordinateNormalizer.normalizeBbox(filtered);
    const center = CoordinateNormalizer.centerOf(normBbox);
    const vel = this.velocityEstimator.update(center.x, center.y, timestamp);

    this.state = {
      detected: true,
      status: "tracking",
      label: "Simulated Object",
      objectId: "sim_obj_1",
      x: center.x,
      y: center.y,
      bbox: normBbox,
      vx: vel.vx,
      vy: vel.vy,
      angle: 0,
      confidence: 1,
      trackingQuality: 1,
      colorProfile: {
        dominantHue: 8,
        dominantSaturation: 0.85,
        dominantValue: 0.78,
      },
      timestamp,
      frameId: this.simFrameId,
      trackingMethod: "simulation-pointer",
      isReacquired: false,
      ageMs: Math.round(timestamp),
      reIdMs: null,
    };
    this.enrollmentFeedback = {
      ...this.enrollmentFeedback,
      phase: "TRACKING",
      message: "Simulation mode active (not real camera CV).",
    };
    this.profileUpdateAllowed = false;
    this.profileUpdateBlockReason = "Simulation mode";
    this.recordPerformance(t0, timestamp);
    this.emit();
    return this.getState();
  }

  private handleAcquiredFrame(frame: AcquiredFrame): void {
    if (this.isProcessingFrame) {
      this.droppedFrames += 1;
      return;
    }
    if (this.config.targetProcessingFps > 0) {
      const minIntervalMs = 1000 / Math.max(5, this.config.targetProcessingFps);
      if (frame.timestamp - this.lastProcessedFrameAt < minIntervalMs) {
        return;
      }
    }
    this.isProcessingFrame = true;
    try {
      this.lastProcessedFrameAt = frame.timestamp;
      this.processFrame(frame.imageData, frame.timestamp, frame.frameId);
    } finally {
      this.isProcessingFrame = false;
    }
  }

  private recordPerformance(startMs: number, frameTimestamp: number): void {
    const now = performance.now();
    this.lastProcessingTimeMs = Number((now - startMs).toFixed(2));
    this.lastLatencyMs = Number(Math.max(this.lastProcessingTimeMs, now - frameTimestamp).toFixed(2));

    if (this.prevArrivalTimestamp !== null && frameTimestamp > this.prevArrivalTimestamp) {
      this.lastFrameIntervalMs = Number((frameTimestamp - this.prevArrivalTimestamp).toFixed(2));
      this.frameIntervals.push(this.lastFrameIntervalMs);
      if (this.frameIntervals.length > 120) {
        this.frameIntervals.shift();
      }
      const sortedInt = [...this.frameIntervals].sort((a, b) => a - b);
      const p95IntIdx = Math.min(sortedInt.length - 1, Math.floor(sortedInt.length * 0.95));
      this.p95FrameIntervalMs = sortedInt[p95IntIdx] ?? this.lastFrameIntervalMs;
    }
    this.prevArrivalTimestamp = frameTimestamp;

    this.processingDurations.push(this.lastProcessingTimeMs);
    if (this.processingDurations.length > 120) {
      this.processingDurations.shift();
    }
    const sorted = [...this.processingDurations].sort((a, b) => a - b);
    const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
    this.p95ProcessingTimeMs = sorted[p95Idx] ?? this.lastProcessingTimeMs;

    this.frameTimes.push(now);
    const cutoff = now - 1000;
    while (this.frameTimes.length > 0 && (this.frameTimes[0] ?? 0) < cutoff) {
      this.frameTimes.shift();
    }
    this.fps = this.frameTimes.length;
  }

  private emit(): void {
    const snapshot = this.getTelemetry();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopCamera();
    this.lastVideoElement = null;
    this.cameraManager.dispose();
    this.modelManager.dispose();
    this.listeners.clear();
  }
}
