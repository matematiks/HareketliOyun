import type { PoseTrackingStatus } from "./PoseTypes.ts";

export interface PoseStateMachineOptions {
  lostFrameThreshold?: number;
  reacquireFrameThreshold?: number;
}

/**
 * Deterministic state machine for human pose tracking lifecycle:
 * initializing -> tracking -> lost -> reacquiring -> tracking
 */
export class PoseStateMachine {
  private status: PoseTrackingStatus = "initializing";
  private consecutiveMisses = 0;
  private consecutiveHits = 0;
  private lostAtTimestamp: number | null = null;
  private readonly lostFrameThreshold: number;
  private readonly reacquireFrameThreshold: number;

  constructor(options?: PoseStateMachineOptions) {
    this.lostFrameThreshold = Math.max(1, options?.lostFrameThreshold ?? 3);
    this.reacquireFrameThreshold = Math.max(1, options?.reacquireFrameThreshold ?? 2);
  }

  public getStatus(): PoseTrackingStatus {
    return this.status;
  }

  public getLostDurationMs(nowTimestamp: number): number | null {
    if (this.status !== "lost" && this.status !== "reacquiring") {
      return null;
    }
    if (this.lostAtTimestamp === null) return null;
    return Math.max(0, Math.round(nowTimestamp - this.lostAtTimestamp));
  }

  public reset(initialStatus: PoseTrackingStatus = "initializing"): void {
    this.status = initialStatus;
    this.consecutiveMisses = 0;
    this.consecutiveHits = 0;
    this.lostAtTimestamp = null;
  }

  public update(detected: boolean, timestamp: number): PoseTrackingStatus {
    if (detected) {
      this.consecutiveMisses = 0;
      this.consecutiveHits += 1;

      if (this.status === "initializing" || this.status === "idle") {
        this.status = "tracking";
        this.lostAtTimestamp = null;
      } else if (this.status === "lost") {
        this.status =
          this.consecutiveHits >= this.reacquireFrameThreshold
            ? "tracking"
            : "reacquiring";
        if (this.status === "tracking") {
          this.lostAtTimestamp = null;
        }
      } else if (this.status === "reacquiring") {
        if (this.consecutiveHits >= this.reacquireFrameThreshold) {
          this.status = "tracking";
          this.lostAtTimestamp = null;
        }
      }
      return this.status;
    }

    // Not detected
    this.consecutiveHits = 0;
    this.consecutiveMisses += 1;

    if (this.status === "tracking" || this.status === "reacquiring") {
      if (this.consecutiveMisses >= this.lostFrameThreshold) {
        this.status = "lost";
        if (this.lostAtTimestamp === null) {
          this.lostAtTimestamp = timestamp;
        }
      }
    }

    return this.status;
  }
}
