import type { ContinuousMotionState } from "../human/MotionOutputAPI.ts";
import { MotionEventFactory } from "./MotionEventFactory.ts";
import {
  createDefaultMotionEventThresholds,
  type ActionDetector,
  type ActionDetectorContext,
  type ActionDetectorFactory,
  type DetectorErrorListener,
  type MotionEvent,
  type MotionEventEndReason,
  type MotionEventThresholdsConfig,
} from "./MotionEventsAPI.ts";
import type { MovementEventDispatcher } from "./MovementEventDispatcher.ts";

interface PlayerDetectorState {
  lastTimestamp: number;
  detectors: ActionDetector[];
}

/**
 * Orchestrates per-player ActionDetectors over ContinuousMotionState frames,
 * enforcing monotonic timestamps, long-gap resets, loss termination, and fault isolation.
 */
export class MovementEventPipeline {
  private readonly dispatcher: MovementEventDispatcher;
  private readonly detectorFactories: readonly ActionDetectorFactory[];
  private readonly thresholds: MotionEventThresholdsConfig;
  private readonly eventFactory = new MotionEventFactory();
  private readonly onDetectorError?: DetectorErrorListener;
  private playerStates = new Map<string, PlayerDetectorState>();

  constructor(
    dispatcher: MovementEventDispatcher,
    detectorFactories: readonly ActionDetectorFactory[] = [],
    partialThresholds?: Partial<MotionEventThresholdsConfig>,
    onDetectorError?: DetectorErrorListener
  ) {
    this.dispatcher = dispatcher;
    this.detectorFactories = [...detectorFactories];
    this.thresholds = {
      ...createDefaultMotionEventThresholds(),
      ...partialThresholds,
    };
    this.onDetectorError = onDetectorError;
  }

  public getThresholds(): MotionEventThresholdsConfig {
    return { ...this.thresholds };
  }

  public process(state: ContinuousMotionState): MotionEvent[] {
    if (!Number.isFinite(state.timestamp)) {
      return [];
    }

    const playerId = state.playerId || "player-1";
    let pState = this.playerStates.get(playerId);
    if (!pState) {
      pState = {
        lastTimestamp: -Infinity,
        detectors: this.detectorFactories.map((factory) => factory(this.thresholds)),
      };
      this.playerStates.set(playerId, pState);
    }

    // Reject duplicate or backwards timestamps cleanly
    if (state.timestamp <= pState.lastTimestamp) {
      return [];
    }

    const dtMs =
      pState.lastTimestamp === -Infinity
        ? 0
        : state.timestamp - pState.lastTimestamp;
    pState.lastTimestamp = state.timestamp;

    const context: ActionDetectorContext = {
      playerId,
      thresholds: this.thresholds,
      createEvent: (draft) => this.eventFactory.create(playerId, draft),
    };

    const emitted: MotionEvent[] = [];

    // Long frame gap: close active events and reset stale detector confirmation history
    if (dtMs > this.thresholds.maxFrameGapMs) {
      this.closeAndResetAll(pState.detectors, state.timestamp, "timeout", context, emitted);
      this.dispatcher.dispatchAll(emitted);
      return emitted;
    }

    // Tracking lost: close all active events cleanly with endReason="lost"
    if (state.trackingStatus === "lost") {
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
        for (const d of pState.detectors) d.reset();
        this.playerStates.delete(playerId);
      }
      this.eventFactory.reset(playerId);
      return;
    }
    for (const pState of this.playerStates.values()) {
      for (const d of pState.detectors) d.reset();
    }
    this.playerStates.clear();
    this.eventFactory.reset();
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
