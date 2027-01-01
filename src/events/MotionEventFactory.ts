import {
  MOTION_EVENTS_API_VERSION,
  type MotionEvent,
  type MotionEventDraft,
} from "./MotionEventsAPI.ts";

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

/**
 * Deterministic MotionEvent creator with unique eventId and monotonic per-player timestamps.
 */
export class MotionEventFactory {
  private sequence = 0;
  private lastTimestampByPlayer = new Map<string, number>();

  public create(playerId: string, draft: MotionEventDraft): MotionEvent {
    this.sequence += 1;
    const prevTs = this.lastTimestampByPlayer.get(playerId) ?? -Infinity;
    const rawTs = Number.isFinite(draft.timestamp) ? draft.timestamp : 0;
    const timestamp = rawTs > prevTs ? rawTs : prevTs === -Infinity ? 0 : prevTs + 0.01;
    this.lastTimestampByPlayer.set(playerId, timestamp);

    const event: MotionEvent = {
      eventId: `evt:${playerId}:${this.sequence}`,
      apiVersion: MOTION_EVENTS_API_VERSION,
      playerId,
      action: draft.action,
      phase: draft.phase,
      confidence: Number(clamp01(draft.confidence).toFixed(3)),
      timestamp,
    };

    if (draft.endReason !== undefined) {
      event.endReason = draft.endReason;
    }
    if (draft.side !== undefined) {
      event.side = draft.side;
    }
    if (draft.magnitude !== undefined && Number.isFinite(draft.magnitude)) {
      event.magnitude = Number(draft.magnitude.toFixed(4));
    }
    if (
      draft.position !== undefined &&
      Number.isFinite(draft.position.x) &&
      Number.isFinite(draft.position.y)
    ) {
      event.position = {
        x: Number(clamp01(draft.position.x).toFixed(4)),
        y: Number(clamp01(draft.position.y).toFixed(4)),
      };
    }

    return event;
  }

  public reset(playerId?: string): void {
    if (playerId !== undefined) {
      this.lastTimestampByPlayer.delete(playerId);
    } else {
      this.lastTimestampByPlayer.clear();
      this.sequence = 0;
    }
  }
}
