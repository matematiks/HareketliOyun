import type { MotionFilterProfileName } from "./MotionProfiles.ts";
import type { MotionQualitySummary } from "./MotionQualityMonitor.ts";

export interface BenchmarkReport {
  profile: MotionFilterProfileName;
  durationMs: number;
  framesRecorded: number;
  avgFps: number;
  p50PipelineMs: number;
  p95PipelineMs: number;
  p50PoseMs: number;
  p95PoseMs: number;
  stationarySecondDiffMilli: number;
  p95SecondDiffMilli: number;
  droppedFramesDelta: number;
  reacquireLockMs: number | null;
  totalLostDurationMs: number | null;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)));
  return Number((sorted[idx] ?? 0).toFixed(2));
}

/**
 * Bounded 10-second live benchmark recorder for comparing Action / Balanced / Raw profiles.
 */
export class MotionBenchmarkRecorder {
  private active = false;
  private profile: MotionFilterProfileName = "action";
  private startedAt = 0;
  private durationTargetMs = 10000;
  private startDroppedFrames = 0;

  private fpsSamples: number[] = [];
  private pipelineSamples: number[] = [];
  private poseSamples: number[] = [];
  private secondDiffSamples: number[] = [];
  private stationarySamples: number[] = [];
  private latestReport: BenchmarkReport | null = null;

  public isRunning(): boolean {
    return this.active;
  }

  public getLatestReport(): BenchmarkReport | null {
    return this.latestReport;
  }

  public getProgress(now: number): number {
    if (!this.active) return this.latestReport ? 1 : 0;
    return Math.max(0, Math.min(1, (now - this.startedAt) / this.durationTargetMs));
  }

  public start(
    profile: MotionFilterProfileName,
    now: number,
    currentDroppedFrames: number,
    durationMs = 10000
  ): void {
    this.active = true;
    this.profile = profile;
    this.startedAt = now;
    this.durationTargetMs = Math.max(500, durationMs);
    this.startDroppedFrames = currentDroppedFrames;
    this.fpsSamples = [];
    this.pipelineSamples = [];
    this.poseSamples = [];
    this.secondDiffSamples = [];
    this.stationarySamples = [];
    this.latestReport = null;
  }

  public cancel(): void {
    this.active = false;
  }

  public record(
    now: number,
    fps: number,
    summary: MotionQualitySummary
  ): BenchmarkReport | null {
    if (!this.active) return null;

    if (fps > 0) this.fpsSamples.push(fps);
    this.pipelineSamples.push(summary.pipelineLatencyMs);
    this.poseSamples.push(summary.poseProcessingMs);
    this.secondDiffSamples.push(summary.jitterMilli);
    if (summary.stationaryJitterMilli > 0) {
      this.stationarySamples.push(summary.stationaryJitterMilli);
    }

    if (now - this.startedAt >= this.durationTargetMs) {
      this.active = false;
      const sortedPipe = [...this.pipelineSamples].sort((a, b) => a - b);
      const sortedPose = [...this.poseSamples].sort((a, b) => a - b);
      const sorted2nd = [...this.secondDiffSamples].sort((a, b) => a - b);
      const sortedStat = [...this.stationarySamples].sort((a, b) => a - b);
      const avgFps =
        this.fpsSamples.length > 0
          ? Number(
              (
                this.fpsSamples.reduce((acc, v) => acc + v, 0) /
                this.fpsSamples.length
              ).toFixed(1)
            )
          : 0;

      this.latestReport = {
        profile: this.profile,
        durationMs: Math.round(now - this.startedAt),
        framesRecorded: this.pipelineSamples.length,
        avgFps,
        p50PipelineMs: percentile(sortedPipe, 0.5),
        p95PipelineMs: percentile(sortedPipe, 0.95),
        p50PoseMs: percentile(sortedPose, 0.5),
        p95PoseMs: percentile(sortedPose, 0.95),
        stationarySecondDiffMilli: percentile(sortedStat, 0.5),
        p95SecondDiffMilli: percentile(sorted2nd, 0.95),
        droppedFramesDelta: Math.max(
          0,
          summary.droppedFrames - this.startDroppedFrames
        ),
        reacquireLockMs: summary.reacquireLockMs,
        totalLostDurationMs: summary.totalLostDurationMs,
      };
      return this.latestReport;
    }

    return null;
  }
}

export function formatBenchmarkReport(r: BenchmarkReport): string {
  return [
    `Profile: ${r.profile.toUpperCase()} (${(r.durationMs / 1000).toFixed(1)}s, ${r.framesRecorded} frames)`,
    `Avg FPS: ${r.avgFps}`,
    `Pipeline (capture→render-submit): P50 ${r.p50PipelineMs}ms | P95 ${r.p95PipelineMs}ms`,
    `Pose: P50 ${r.p50PoseMs}ms | P95 ${r.p95PoseMs}ms`,
    `Stationary 2nd-Diff: ${r.stationarySecondDiffMilli}‰ | Peak/Motion P95 2nd-Diff: ${r.p95SecondDiffMilli}‰`,
    `Dropped Frames: ${r.droppedFramesDelta}`,
  ].join(" | ");
}
