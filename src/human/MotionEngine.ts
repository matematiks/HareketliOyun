import { OneEuroFilter } from "../motion/OneEuroFilter.ts";
import {
  createDefaultMotionEngineConfig,
  MOTION_API_VERSION,
  type ContinuousMotionState,
  type JointState,
  type MotionCoordinateSpace,
  type MotionEngineConfig,
  type MotionPoseInput,
  type MotionRawLandmark,
  type MotionTrackingStatus,
  type MotionVelocity,
  type NormalizedPoint,
} from "./MotionOutputAPI.ts";
import {
  getMotionFilterProfile,
  type MotionFilterProfileName,
} from "./MotionProfiles.ts";
import {
  POSE_LANDMARK_NAMES,
  type PoseFrame,
  type PoseLandmark,
  type PoseLandmarkName,
} from "./PoseTypes.ts";

interface JointTracker {
  isLimb: boolean;
  fx: OneEuroFilter;
  fy: OneEuroFilter;
  fz: OneEuroFilter;
  wasValid: boolean;
  prevTimestamp: number | null;
  prevPosition: NormalizedPoint | null;
  prevVelocity: MotionVelocity;
}

function isLimbLandmarkIndex(index: number): boolean {
  // Elbows/wrists/hand refs (13..22) and knees/ankles/feet (25..32)
  return (index >= 13 && index <= 22) || (index >= 25 && index <= 32);
}

export type MotionStateListener = (state: ContinuousMotionState) => void;

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function round4(v: number): number {
  return Number(v.toFixed(4));
}

/**
 * Provider-agnostic Human Motion Engine.
 * Normalizes, validates, filters (per-joint OneEuroFilter), and computes velocities
 * on monotonic performance.now() timestamps, outputting ContinuousMotionState v0.1.
 */
export class MotionEngine {
  private config: MotionEngineConfig;
  private jointTrackers: JointTracker[] = [];
  private lastTimestamp = -Infinity;
  private latestState: ContinuousMotionState;
  private listeners = new Set<MotionStateListener>();

  constructor(partialConfig?: Partial<MotionEngineConfig>) {
    const defaults = createDefaultMotionEngineConfig(
      partialConfig?.profile ?? "action"
    );
    this.config = {
      ...defaults,
      ...partialConfig,
      xyFilter: { ...defaults.xyFilter, ...partialConfig?.xyFilter },
      limbXyFilter: {
        ...(partialConfig?.xyFilter ?? defaults.limbXyFilter),
        ...partialConfig?.limbXyFilter,
      },
      zFilter: { ...defaults.zFilter, ...partialConfig?.zFilter },
    };
    this.initTrackers();
    this.latestState = this.createEmptyState(0, 0, true, "initializing", 0);
  }

  public getProfileName(): MotionFilterProfileName {
    return this.config.profile;
  }

  /**
   * Switches filter profile live at runtime without dropping tracking or resetting state.
   */
  public setProfile(profileName: MotionFilterProfileName): void {
    const profile = getMotionFilterProfile(profileName);
    this.config = {
      ...this.config,
      profile: profile.name,
      filteringEnabled: profile.filteringEnabled,
      xyFilter: profile.xyFilter,
      limbXyFilter: profile.limbXyFilter,
      zFilter: profile.zFilter,
      velocitySmoothingAlpha: profile.velocitySmoothingAlpha,
    };
    for (const tracker of this.jointTrackers) {
      const xy = tracker.isLimb ? profile.limbXyFilter : profile.xyFilter;
      tracker.fx.setParameters(xy.minCutoff, xy.beta, xy.dCutoff);
      tracker.fy.setParameters(xy.minCutoff, xy.beta, xy.dCutoff);
      tracker.fz.setParameters(
        profile.zFilter.minCutoff,
        profile.zFilter.beta,
        profile.zFilter.dCutoff
      );
    }
  }

  public getConfig(): MotionEngineConfig {
    return {
      ...this.config,
      xyFilter: { ...this.config.xyFilter },
      limbXyFilter: { ...this.config.limbXyFilter },
      zFilter: { ...this.config.zFilter },
    };
  }

  public updateConfig(partial: Partial<MotionEngineConfig>): void {
    this.config = {
      ...this.config,
      ...partial,
      xyFilter: { ...this.config.xyFilter, ...partial.xyFilter },
      limbXyFilter: {
        ...(partial.xyFilter ?? this.config.limbXyFilter),
        ...partial.limbXyFilter,
      },
      zFilter: { ...this.config.zFilter, ...partial.zFilter },
    };
    // Re-initialize filters when filter tuning changes so parameters take effect cleanly.
    if (partial.xyFilter || partial.limbXyFilter || partial.zFilter) {
      this.initTrackers();
    }
  }

  public getState(): ContinuousMotionState {
    return this.latestState;
  }

  public subscribe(listener: MotionStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public reset(): void {
    this.lastTimestamp = -Infinity;
    for (const tracker of this.jointTrackers) {
      this.resetJointTracker(tracker);
    }
    this.latestState = this.createEmptyState(0, 0, true, "initializing", 0);
  }

  public processPoseFrame(input: MotionPoseInput | PoseFrame): ContinuousMotionState {
    const t0 = performance.now();
    const monotonicTs =
      Number.isFinite(input.timestamp) && input.timestamp > this.lastTimestamp
        ? input.timestamp
        : this.lastTimestamp === -Infinity
          ? 0
          : this.lastTimestamp + 0.01;
    const timestampAdjusted = input.timestamp <= this.lastTimestamp || !Number.isFinite(input.timestamp);
    this.lastTimestamp = monotonicTs;

    const trackingStatus: MotionTrackingStatus =
      input.status === "idle" ? "initializing" : input.status;

    const byIndex = new Map<number, MotionRawLandmark | PoseLandmark>();
    for (const lm of input.landmarks) {
      byIndex.set(lm.index, lm);
    }

    const orderedJoints: JointState[] = [];
    const jointsRecord = {} as Record<PoseLandmarkName, JointState>;
    let validJointCount = 0;

    for (let i = 0; i < POSE_LANDMARK_NAMES.length; i++) {
      const name = POSE_LANDMARK_NAMES[i]!;
      const tracker = this.jointTrackers[i]!;
      const raw = input.detected ? byIndex.get(i) : undefined;

      const jointState = this.processJoint(
        i,
        name,
        raw,
        tracker,
        monotonicTs,
        timestampAdjusted
      );

      if (jointState.valid) {
        validJointCount += 1;
      }
      orderedJoints.push(jointState);
      jointsRecord[name] = jointState;
    }

    const aspectRatio =
      "aspectRatio" in input &&
      typeof input.aspectRatio === "number" &&
      Number.isFinite(input.aspectRatio) &&
      input.aspectRatio > 0
        ? Number(input.aspectRatio.toFixed(6))
        : Number((4 / 3).toFixed(6));

    const { bodyCenter, bodyScale } = this.computeBodyMetrics(
      jointsRecord,
      aspectRatio
    );
    const processingTimeMs = Number((performance.now() - t0).toFixed(3));

    const coordinateSpace: MotionCoordinateSpace = {
      origin: "top-left",
      xRange: [0, 1],
      yRange: [0, 1],
      zSemantics: "hip-relative-depth",
      velocityUnit: "normalized-units-per-second",
      timestampSource: "performance.now-ms",
      mirrored: input.mirrored,
      aspectRatio,
    };

    const nextState: ContinuousMotionState = {
      apiVersion: MOTION_API_VERSION,
      playerId: this.config.playerId,
      timestamp: monotonicTs,
      frameId: input.frameId,
      coordinateSpace,
      trackingStatus,
      joints: jointsRecord,
      orderedJoints,
      bodyCenter,
      bodyScale,
      validJointCount,
      processingTimeMs,
    };

    this.latestState = nextState;
    for (const listener of this.listeners) {
      listener(nextState);
    }
    return nextState;
  }

  private initTrackers(): void {
    const { xyFilter, limbXyFilter, zFilter } = this.config;
    this.jointTrackers = POSE_LANDMARK_NAMES.map((_, index) => {
      const isLimb = isLimbLandmarkIndex(index);
      const xy = isLimb ? limbXyFilter : xyFilter;
      return {
        isLimb,
        fx: new OneEuroFilter(xy.minCutoff, xy.beta, xy.dCutoff),
        fy: new OneEuroFilter(xy.minCutoff, xy.beta, xy.dCutoff),
        fz: new OneEuroFilter(zFilter.minCutoff, zFilter.beta, zFilter.dCutoff),
        wasValid: false,
        prevTimestamp: null,
        prevPosition: null,
        prevVelocity: { vx: 0, vy: 0, vz: 0 },
      };
    });
  }

  private resetJointTracker(tracker: JointTracker): void {
    tracker.fx.reset();
    tracker.fy.reset();
    tracker.fz.reset();
    tracker.wasValid = false;
    tracker.prevTimestamp = null;
    tracker.prevPosition = null;
    tracker.prevVelocity = { vx: 0, vy: 0, vz: 0 };
  }

  private processJoint(
    index: number,
    name: PoseLandmarkName,
    raw: MotionRawLandmark | PoseLandmark | undefined,
    tracker: JointTracker,
    timestamp: number,
    timestampAdjusted: boolean
  ): JointState {
    if (!raw) {
      this.resetJointTracker(tracker);
      return {
        index,
        name,
        valid: false,
        confidence: 0,
        position: null,
        velocity: null,
      };
    }

    const rawConfidence =
      "confidence" in raw ? raw.confidence : raw.visibility;
    const confidence = clamp01(rawConfidence);
    const coordsFinite =
      Number.isFinite(raw.x) &&
      Number.isFinite(raw.y) &&
      Number.isFinite(raw.z);

    if (!coordsFinite || confidence < this.config.minLandmarkConfidence) {
      this.resetJointTracker(tracker);
      return {
        index,
        name,
        valid: false,
        confidence: round4(confidence),
        position: null,
        velocity: null,
      };
    }

    const dtMs =
      tracker.prevTimestamp !== null ? timestamp - tracker.prevTimestamp : null;
    const largeGap =
      dtMs !== null && dtMs > this.config.maxValidDtMs;

    // Reset filter history if returning from invalid state or after a long frame gap
    if (!tracker.wasValid || largeGap) {
      this.resetJointTracker(tracker);
    }

    const clampedX = clamp01(raw.x);
    const clampedY = clamp01(raw.y);
    const clampedZ = Number.isFinite(raw.z) ? raw.z : 0;

    const filteredPos: NormalizedPoint = this.config.filteringEnabled
      ? {
          x: round4(clamp01(tracker.fx.filter(clampedX, timestamp))),
          y: round4(clamp01(tracker.fy.filter(clampedY, timestamp))),
          z: round4(tracker.fz.filter(clampedZ, timestamp)),
          confidence: round4(confidence),
        }
      : {
          x: round4(clampedX),
          y: round4(clampedY),
          z: round4(clampedZ),
          confidence: round4(confidence),
        };

    let velocity: MotionVelocity = { vx: 0, vy: 0, vz: 0 };
    if (
      !timestampAdjusted &&
      tracker.wasValid &&
      tracker.prevPosition !== null &&
      dtMs !== null &&
      dtMs >= this.config.minValidDtMs &&
      dtMs <= this.config.maxValidDtMs
    ) {
      const dtSec = dtMs / 1000;
      const rawVx = (filteredPos.x - tracker.prevPosition.x) / dtSec;
      const rawVy = (filteredPos.y - tracker.prevPosition.y) / dtSec;
      const rawVz = (filteredPos.z - tracker.prevPosition.z) / dtSec;

      const alpha = Math.max(0.01, Math.min(1, this.config.velocitySmoothingAlpha));
      velocity = {
        vx: round4(alpha * rawVx + (1 - alpha) * tracker.prevVelocity.vx),
        vy: round4(alpha * rawVy + (1 - alpha) * tracker.prevVelocity.vy),
        vz: round4(alpha * rawVz + (1 - alpha) * tracker.prevVelocity.vz),
      };
    } else if (
      (timestampAdjusted || (dtMs !== null && dtMs < this.config.minValidDtMs)) &&
      tracker.wasValid
    ) {
      // Irregular/duplicate timestamp: never divide by near-zero dt
      velocity = { vx: 0, vy: 0, vz: 0 };
    }

    tracker.wasValid = true;
    tracker.prevTimestamp = timestamp;
    tracker.prevPosition = filteredPos;
    tracker.prevVelocity = velocity;

    return {
      index,
      name,
      valid: true,
      confidence: filteredPos.confidence,
      position: filteredPos,
      velocity,
    };
  }

  private computeBodyMetrics(
    joints: Record<PoseLandmarkName, JointState>,
    aspectRatio = 4 / 3
  ): {
    bodyCenter: NormalizedPoint | null;
    bodyScale: number | null;
  } {
    const lHip = joints.left_hip;
    const rHip = joints.right_hip;
    const lShoulder = joints.left_shoulder;
    const rShoulder = joints.right_shoulder;

    let bodyCenter: NormalizedPoint | null = null;
    if (lHip.valid && rHip.valid && lHip.position && rHip.position) {
      bodyCenter = {
        x: round4((lHip.position.x + rHip.position.x) / 2),
        y: round4((lHip.position.y + rHip.position.y) / 2),
        z: round4((lHip.position.z + rHip.position.z) / 2),
        confidence: round4((lHip.confidence + rHip.confidence) / 2),
      };
    } else if (
      lShoulder.valid &&
      rShoulder.valid &&
      lShoulder.position &&
      rShoulder.position
    ) {
      bodyCenter = {
        x: round4((lShoulder.position.x + rShoulder.position.x) / 2),
        y: round4((lShoulder.position.y + rShoulder.position.y) / 2),
        z: round4((lShoulder.position.z + rShoulder.position.z) / 2),
        confidence: round4((lShoulder.confidence + rShoulder.confidence) / 2),
      };
    }

    let bodyScale: number | null = null;
    if (
      lShoulder.valid &&
      rShoulder.valid &&
      lHip.valid &&
      rHip.valid &&
      lShoulder.position &&
      rShoulder.position &&
      lHip.position &&
      rHip.position
    ) {
      const shoulderMidX = (lShoulder.position.x + rShoulder.position.x) / 2;
      const shoulderMidY = (lShoulder.position.y + rShoulder.position.y) / 2;
      const hipMidX = (lHip.position.x + rHip.position.x) / 2;
      const hipMidY = (lHip.position.y + rHip.position.y) / 2;
      bodyScale = round4(
        Math.hypot((shoulderMidX - hipMidX) * aspectRatio, shoulderMidY - hipMidY)
      );
    }

    return { bodyCenter, bodyScale };
  }

  private createEmptyState(
    timestamp: number,
    frameId: number,
    mirrored: boolean,
    trackingStatus: MotionTrackingStatus,
    processingTimeMs: number
  ): ContinuousMotionState {
    const orderedJoints: JointState[] = [];
    const jointsRecord = {} as Record<PoseLandmarkName, JointState>;
    for (let i = 0; i < POSE_LANDMARK_NAMES.length; i++) {
      const name = POSE_LANDMARK_NAMES[i]!;
      const empty: JointState = {
        index: i,
        name,
        valid: false,
        confidence: 0,
        position: null,
        velocity: null,
      };
      orderedJoints.push(empty);
      jointsRecord[name] = empty;
    }

    return {
      apiVersion: MOTION_API_VERSION,
      playerId: this.config.playerId,
      timestamp,
      frameId,
      coordinateSpace: {
        origin: "top-left",
        xRange: [0, 1],
        yRange: [0, 1],
        zSemantics: "hip-relative-depth",
        velocityUnit: "normalized-units-per-second",
        timestampSource: "performance.now-ms",
        mirrored,
        aspectRatio: Number((4 / 3).toFixed(6)),
      },
      trackingStatus,
      joints: jointsRecord,
      orderedJoints,
      bodyCenter: null,
      bodyScale: null,
      validJointCount: 0,
      processingTimeMs,
    };
  }
}
