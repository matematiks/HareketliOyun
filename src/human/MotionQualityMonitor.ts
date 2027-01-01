import type { ContinuousMotionState } from "./MotionOutputAPI.ts";
import type { PoseLandmarkName } from "./PoseTypes.ts";

export interface QualityTimingInput {
  /** Time from frame capture/callback timestamp to avatar/skeleton render submit (ms) */
  pipelineLatencyMs: number;
  /** Delay between frame callback timestamp and processing start (ms) */
  queueDelayMs?: number;
  poseProcessingMs: number;
  avatarProcessingMs: number;
  droppedFrames: number;
  cameraProducedFrames?: number;
  processedFrames?: number;
  cameraSkippedFrames?: number;
}

export interface MotionQualitySummary {
  sampleCount: number;
  pipelineLatencyMs: number;
  p50PipelineLatencyMs: number;
  p95PipelineLatencyMs: number;
  queueDelayMs: number;
  p50QueueDelayMs: number;
  p95QueueDelayMs: number;
  poseProcessingMs: number;
  p50PoseMs: number;
  p95PoseMs: number;
  motionProcessingMs: number;
  p50MotionMs: number;
  p95MotionMs: number;
  avatarProcessingMs: number;
  p50AvatarMs: number;
  p95AvatarMs: number;
  /** Latest 2nd-difference metric across core joints in milli-units (0.001 normalized) */
  jitterMilli: number;
  p95JitterMilli: number;
  /** P50 of 2nd-difference measured strictly during stationary frames (speed < 0.15/s) */
  stationaryJitterMilli: number;
  /** Active lost duration if currently lost/reacquiring */
  activeLostDurationMs: number | null;
  /** Most recent complete lost->tracking session duration (ms) */
  totalLostDurationMs: number | null;
  /** Most recent reacquiring->tracking lock duration (ms) */
  reacquireLockMs: number | null;
  /** Alias preserved for compatibility */
  lastReacquisitionMs: number | null;
  droppedFrames: number;
  cameraProducedFrames: number;
  processedFrames: number;
  cameraSkippedFrames: number;
}

const CORE_JITTER_JOINTS: readonly PoseLandmarkName[] = [
  "nose",
  "left_shoulder",
  "right_shoulder",
  "left_wrist",
  "right_wrist",
  "left_hip",
  "right_hip",
  "left_ankle",
  "right_ankle",
];

const STATIONARY_SPEED_THRESHOLD = 0.15; // normalized units per second

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)));
  return Number((sorted[idx] ?? 0).toFixed(2));
}

function pushBounded(arr: number[], value: number, maxSamples: number): void {
  arr.push(value);
  if (arr.length > maxSamples) {
    arr.shift();
  }
}

/**
 * Bounded-memory quality & latency telemetry collector (Phase 5).
 * Separates capture-to-render-submit pipeline latency from physical display presentation,
 * separates stationary jitter from active motion 2nd-difference, and separates
 * Total Lost Duration from Reacquiring -> Tracking Lock Time.
 */
export class MotionQualityMonitor {
  private readonly maxSamples: number;
  private pipelineLatencies: number[] = [];
  private queueDelays: number[] = [];
  private poseDurations: number[] = [];
  private motionDurations: number[] = [];
  private avatarDurations: number[] = [];
  private jitterSamples: number[] = [];
  private stationaryJitterSamples: number[] = [];

  private prevPositions = new Map<PoseLandmarkName, { x: number; y: number }>();
  private prevPrevPositions = new Map<PoseLandmarkName, { x: number; y: number }>();

  private lostStartedAt: number | null = null;
  private reacqStartedAt: number | null = null;
  private totalLostDurationMs: number | null = null;
  private reacquireLockMs: number | null = null;

  private lastPipelineMs = 0;
  private lastQueueDelayMs = 0;
  private lastPoseMs = 0;
  private lastMotionMs = 0;
  private lastAvatarMs = 0;
  private lastJitterMilli = 0;
  private droppedFrames = 0;
  private cameraProducedFrames = 0;
  private processedFrames = 0;
  private cameraSkippedFrames = 0;
  private lastTimestamp = 0;

  constructor(maxSamples = 180) {
    this.maxSamples = Math.max(5, maxSamples);
  }

  public reset(): void {
    this.pipelineLatencies = [];
    this.queueDelays = [];
    this.poseDurations = [];
    this.motionDurations = [];
    this.avatarDurations = [];
    this.jitterSamples = [];
    this.stationaryJitterSamples = [];
    this.prevPositions.clear();
    this.prevPrevPositions.clear();
    this.lostStartedAt = null;
    this.reacqStartedAt = null;
    this.totalLostDurationMs = null;
    this.reacquireLockMs = null;
    this.lastPipelineMs = 0;
    this.lastQueueDelayMs = 0;
    this.lastPoseMs = 0;
    this.lastMotionMs = 0;
    this.lastAvatarMs = 0;
    this.lastJitterMilli = 0;
    this.droppedFrames = 0;
    this.cameraProducedFrames = 0;
    this.processedFrames = 0;
    this.cameraSkippedFrames = 0;
    this.lastTimestamp = 0;
  }

  public recordSample(
    state: ContinuousMotionState,
    timing: QualityTimingInput
  ): void {
    this.lastTimestamp = state.timestamp;
    this.lastPipelineMs = Number(timing.pipelineLatencyMs.toFixed(2));
    this.lastQueueDelayMs = Number((timing.queueDelayMs ?? 0).toFixed(2));
    this.lastPoseMs = Number(timing.poseProcessingMs.toFixed(2));
    this.lastMotionMs = Number(state.processingTimeMs.toFixed(2));
    this.lastAvatarMs = Number(timing.avatarProcessingMs.toFixed(2));
    this.droppedFrames = timing.droppedFrames;
    this.cameraProducedFrames = timing.cameraProducedFrames ?? this.cameraProducedFrames + 1;
    this.processedFrames = timing.processedFrames ?? this.processedFrames + 1;
    this.cameraSkippedFrames = timing.cameraSkippedFrames ?? this.cameraSkippedFrames;

    pushBounded(this.pipelineLatencies, this.lastPipelineMs, this.maxSamples);
    pushBounded(this.queueDelays, this.lastQueueDelayMs, this.maxSamples);
    pushBounded(this.poseDurations, this.lastPoseMs, this.maxSamples);
    pushBounded(this.motionDurations, this.lastMotionMs, this.maxSamples);
    pushBounded(this.avatarDurations, this.lastAvatarMs, this.maxSamples);

    // Track Total Lost Duration vs Reacquiring -> Tracking Lock Time
    if (state.trackingStatus === "lost") {
      if (this.lostStartedAt === null) {
        this.lostStartedAt = state.timestamp;
      }
      this.reacqStartedAt = null;
    } else if (state.trackingStatus === "reacquiring") {
      if (this.lostStartedAt === null) {
        this.lostStartedAt = state.timestamp;
      }
      if (this.reacqStartedAt === null) {
        this.reacqStartedAt = state.timestamp;
      }
    } else if (state.trackingStatus === "tracking") {
      if (this.lostStartedAt !== null) {
        this.totalLostDurationMs = Math.max(
          0,
          Math.round(state.timestamp - this.lostStartedAt)
        );
        this.lostStartedAt = null;
      }
      if (this.reacqStartedAt !== null) {
        this.reacquireLockMs = Math.max(
          0,
          Math.round(state.timestamp - this.reacqStartedAt)
        );
        this.reacqStartedAt = null;
      }
    }

    // Compute 2nd-difference metric across valid core joints & separate stationary jitter
    let jitterSum = 0;
    let jitterCount = 0;
    let speedSum = 0;
    let speedCount = 0;

    for (const name of CORE_JITTER_JOINTS) {
      const j = state.joints[name];
      if (!j || !j.valid || !j.position) {
        this.prevPositions.delete(name);
        this.prevPrevPositions.delete(name);
        continue;
      }

      if (j.velocity) {
        speedSum += Math.hypot(j.velocity.vx, j.velocity.vy);
        speedCount += 1;
      }

      const curr = { x: j.position.x, y: j.position.y };
      const p1 = this.prevPositions.get(name);
      const p2 = this.prevPrevPositions.get(name);
      if (p1 && p2) {
        const d2x = curr.x - 2 * p1.x + p2.x;
        const d2y = curr.y - 2 * p1.y + p2.y;
        jitterSum += Math.hypot(d2x, d2y) * 1000;
        jitterCount += 1;
      }

      if (p1) {
        this.prevPrevPositions.set(name, p1);
      }
      this.prevPositions.set(name, curr);
    }

    if (jitterCount > 0) {
      this.lastJitterMilli = Number((jitterSum / jitterCount).toFixed(2));
      pushBounded(this.jitterSamples, this.lastJitterMilli, this.maxSamples);

      const meanSpeed = speedCount > 0 ? speedSum / speedCount : 0;
      if (meanSpeed < STATIONARY_SPEED_THRESHOLD) {
        pushBounded(
          this.stationaryJitterSamples,
          this.lastJitterMilli,
          this.maxSamples
        );
      }
    }
  }

  public getSummary(): MotionQualitySummary {
    const sortedPipeline = [...this.pipelineLatencies].sort((a, b) => a - b);
    const sortedQueue = [...this.queueDelays].sort((a, b) => a - b);
    const sortedPose = [...this.poseDurations].sort((a, b) => a - b);
    const sortedMotion = [...this.motionDurations].sort((a, b) => a - b);
    const sortedAvatar = [...this.avatarDurations].sort((a, b) => a - b);
    const sortedJitter = [...this.jitterSamples].sort((a, b) => a - b);
    const sortedStationary = [...this.stationaryJitterSamples].sort((a, b) => a - b);

    const activeLostDurationMs =
      this.lostStartedAt !== null
        ? Math.max(0, Math.round(this.lastTimestamp - this.lostStartedAt))
        : null;

    return {
      sampleCount: this.pipelineLatencies.length,
      pipelineLatencyMs: this.lastPipelineMs,
      p50PipelineLatencyMs: percentile(sortedPipeline, 0.5),
      p95PipelineLatencyMs: percentile(sortedPipeline, 0.95),
      queueDelayMs: this.lastQueueDelayMs,
      p50QueueDelayMs: percentile(sortedQueue, 0.5),
      p95QueueDelayMs: percentile(sortedQueue, 0.95),
      poseProcessingMs: this.lastPoseMs,
      p50PoseMs: percentile(sortedPose, 0.5),
      p95PoseMs: percentile(sortedPose, 0.95),
      motionProcessingMs: this.lastMotionMs,
      p50MotionMs: percentile(sortedMotion, 0.5),
      p95MotionMs: percentile(sortedMotion, 0.95),
      avatarProcessingMs: this.lastAvatarMs,
      p50AvatarMs: percentile(sortedAvatar, 0.5),
      p95AvatarMs: percentile(sortedAvatar, 0.95),
      jitterMilli: this.lastJitterMilli,
      p95JitterMilli: percentile(sortedJitter, 0.95),
      stationaryJitterMilli: percentile(sortedStationary, 0.5),
      activeLostDurationMs,
      totalLostDurationMs: this.totalLostDurationMs,
      reacquireLockMs: this.reacquireLockMs,
      lastReacquisitionMs: this.totalLostDurationMs,
      droppedFrames: this.droppedFrames,
      cameraProducedFrames: this.cameraProducedFrames,
      processedFrames: this.processedFrames,
      cameraSkippedFrames: this.cameraSkippedFrames,
    };
  }
}
