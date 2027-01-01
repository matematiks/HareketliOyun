import type { ContinuousMotionState } from "../human/MotionOutputAPI.ts";
import { MotionEventFactory } from "./MotionEventFactory.ts";
import {
  createDefaultMotionEventThresholds,
  type ActionDetector,
  type ActionDetectorContext,
  type ActionDetectorFactory,
  type DetectorDiagnosticEntry,
  type DetectorErrorListener,
  type MotionEvent,
  type MotionEventEndReason,
  type MotionEventThresholdsConfig,
} from "./MotionEventsAPI.ts";
import type { MovementEventDispatcher } from "./MovementEventDispatcher.ts";
import {
  PostureReference,
  type PostureCalibrationStatus,
} from "./PostureReference.ts";

interface PlayerDetectorState {
  lastTimestamp: number;
  postureRef: PostureReference;
  detectors: ActionDetector[];
}

export interface PostureCalibrationSnapshot {
  status: PostureCalibrationStatus;
  countdownSeconds: number;
}

/**
 * Orchestrates per-player ActionDetectors over ContinuousMotionState frames,
 * enforcing monotonic timestamps, shared PostureReference ownership, long-gap resets,
 * loss termination, and fault isolation.
 */
export type DiagnosticListener = (entry: DetectorDiagnosticEntry) => void;

export class MovementEventPipeline {
  private readonly dispatcher: MovementEventDispatcher;
  private readonly detectorFactories: readonly ActionDetectorFactory[];
  private readonly thresholds: MotionEventThresholdsConfig;
  private readonly eventFactory = new MotionEventFactory();
  private readonly onDetectorError?: DetectorErrorListener;
  private onDiagnostic?: DiagnosticListener;
  private playerStates = new Map<string, PlayerDetectorState>();

  constructor(
    dispatcher: MovementEventDispatcher,
    detectorFactories: readonly ActionDetectorFactory[] = [],
    partialThresholds?: Partial<MotionEventThresholdsConfig>,
    onDetectorError?: DetectorErrorListener,
    onDiagnostic?: DiagnosticListener
  ) {
    this.dispatcher = dispatcher;
    this.detectorFactories = [...detectorFactories];
    this.thresholds = {
      ...createDefaultMotionEventThresholds(),
      ...partialThresholds,
    };
    this.onDetectorError = onDetectorError;
    this.onDiagnostic = onDiagnostic;
  }

  public setDiagnosticListener(listener?: DiagnosticListener): void {
    this.onDiagnostic = listener;
  }

  public getThresholds(): MotionEventThresholdsConfig {
    return { ...this.thresholds };
  }

  public getPostureCalibrationSnapshot(
    playerId = "player-1"
  ): PostureCalibrationSnapshot {
    const pState = this.playerStates.get(playerId);
    if (!pState) {
      return { status: "waiting", countdownSeconds: 0 };
    }
    return {
      status: pState.postureRef.getStatus(),
      countdownSeconds: pState.postureRef.getCountdownSeconds(),
    };
  }

  public beginManualCalibration(
    seconds = 3,
    playerId = "player-1",
    timestamp = performance.now()
  ): void {
    const pState = this.ensurePlayerState(playerId);
    const context: ActionDetectorContext = {
      playerId,
      thresholds: this.thresholds,
      createEvent: (draft) => this.eventFactory.create(playerId, draft),
      onDiagnostic: this.onDiagnostic,
    };
    const emitted: MotionEvent[] = [];
    this.closeAndResetAll(pState.detectors, timestamp, "reset", context, emitted);
    this.dispatcher.dispatchAll(emitted);
    pState.postureRef.beginManualCountdown(seconds);
  }

  public tickManualCalibration(remainingSeconds: number, playerId = "player-1"): void {
    const pState = this.playerStates.get(playerId);
    pState?.postureRef.tickManualCountdown(remainingSeconds);
  }

  public completeManualCalibration(playerId = "player-1"): void {
    const pState = this.playerStates.get(playerId);
    pState?.postureRef.completeManualCountdown();
  }

  public cancelManualCalibration(playerId = "player-1"): void {
    const pState = this.playerStates.get(playerId);
    pState?.postureRef.cancelManualCountdown();
  }

  public process(state: ContinuousMotionState): MotionEvent[] {
    if (!Number.isFinite(state.timestamp)) {
      return [];
    }

    const playerId = state.playerId || "player-1";
    const pState = this.ensurePlayerState(playerId);

    // Reject duplicate or backwards timestamps cleanly
    if (state.timestamp <= pState.lastTimestamp) {
      return [];
    }

    const prevTimestamp = pState.lastTimestamp;
    const dtMs =
      prevTimestamp === -Infinity ? 0 : state.timestamp - prevTimestamp;
    pState.lastTimestamp = state.timestamp;

    const context: ActionDetectorContext = {
      playerId,
      thresholds: this.thresholds,
      createEvent: (draft) => this.eventFactory.create(playerId, draft),
      onDiagnostic: this.onDiagnostic,
    };

    const emitted: MotionEvent[] = [];

    // Long frame gap: close active events and reset stale detector confirmation history,
    // preserving shared posture calibration across short gaps.
    if (dtMs > this.thresholds.maxFrameGapMs) {
      if (prevTimestamp !== -Infinity) {
        pState.postureRef.markLost(prevTimestamp);
      }
      pState.postureRef.markLost(state.timestamp);
      this.closeAndResetAll(pState.detectors, state.timestamp, "timeout", context, emitted);
      this.dispatcher.dispatchAll(emitted);
      return emitted;
    }

    // Tracking lost: close all active events cleanly with endReason="lost"
    if (state.trackingStatus === "lost") {
      pState.postureRef.markLost(state.timestamp);
      this.closeAndResetAll(pState.detectors, state.timestamp, "lost", context, emitted);
      this.dispatcher.dispatchAll(emitted);
      return emitted;
    }

    for (const detector of pState.detectors) {
      try {
        const events = detector.process(state, context);
        for (const evt of events) {
          emitted.push(evt);
        }
      } catch (err) {
        this.onDetectorError?.(err, detector.action, playerId);
      }
    }

    this.dispatcher.dispatchAll(emitted);
    return emitted;
  }

  public reset(playerId?: string): void {
    if (playerId !== undefined) {
      const pState = this.playerStates.get(playerId);
      if (pState) {
        pState.postureRef.reset();
        for (const d of pState.detectors) d.reset();
        this.playerStates.delete(playerId);
      }
      this.eventFactory.reset(playerId);
      return;
    }
    for (const pState of this.playerStates.values()) {
      pState.postureRef.reset();
      for (const d of pState.detectors) d.reset();
    }
    this.playerStates.clear();
    this.eventFactory.reset();
  }

  private ensurePlayerState(playerId: string): PlayerDetectorState {
    let pState = this.playerStates.get(playerId);
    if (!pState) {
      const postureRef = new PostureReference();
      pState = {
        lastTimestamp: -Infinity,
        postureRef,
        detectors: this.detectorFactories.map((factory) =>
          factory(this.thresholds, postureRef)
        ),
      };
      this.playerStates.set(playerId, pState);
    }
    return pState;
  }

  private closeAndResetAll(
    detectors: readonly ActionDetector[],
    timestamp: number,
    reason: MotionEventEndReason,
    context: ActionDetectorContext,
    out: MotionEvent[]
  ): void {
    for (const detector of detectors) {
      try {
        const endEvt = detector.forceEnd(timestamp, reason, context);
        if (endEvt) {
          out.push(endEvt);
        }
        detector.reset();
      } catch (err) {
        this.onDetectorError?.(err, detector.action, context.playerId);
      }
    }
  }
}
