import type {
  HandSide,
  MotionActionType,
  MotionEvent,
  MotionEventEndReason,
} from "./MotionEventsAPI.ts";

export interface ActiveMotionSummary {
  action: MotionActionType;
  confidence: number;
  side?: HandSide;
  startedAt: number;
  lastUpdatedAt: number;
}

export interface LoggedMotionEvent {
  eventId: string;
  action: MotionActionType;
  phase: "started" | "ended";
  endReason?: MotionEventEndReason;
  confidence: number;
  timestamp: number;
  side?: HandSide;
}

/**
 * Bounded event monitor state holding active movements and the last N (default 50) transitions.
 */
export class EventMonitorStore {
  private readonly maxEvents: number;
  private active = new Map<MotionActionType, ActiveMotionSummary>();
  private history: LoggedMotionEvent[] = [];

  constructor(maxEvents = 50) {
    this.maxEvents = Math.max(1, maxEvents);
  }

  public record(event: MotionEvent): void {
    if (event.phase === "started") {
      this.active.set(event.action, {
        action: event.action,
        confidence: event.confidence,
        side: event.side,
        startedAt: event.timestamp,
        lastUpdatedAt: event.timestamp,
      });
      this.pushHistory({
        eventId: event.eventId,
        action: event.action,
        phase: "started",
        confidence: event.confidence,
        timestamp: event.timestamp,
        side: event.side,
      });
      return;
    }

    if (event.phase === "ongoing") {
      const existing = this.active.get(event.action);
      this.active.set(event.action, {
        action: event.action,
        confidence: event.confidence,
        side: event.side,
        startedAt: existing?.startedAt ?? event.timestamp,
        lastUpdatedAt: event.timestamp,
      });
      return;
    }

    if (event.phase === "ended") {
      this.active.delete(event.action);
      this.pushHistory({
        eventId: event.eventId,
        action: event.action,
        phase: "ended",
        endReason: event.endReason,
        confidence: event.confidence,
        timestamp: event.timestamp,
        side: event.side,
      });
    }
  }

  public getActiveActions(): ActiveMotionSummary[] {
    return [...this.active.values()];
  }

  public getRecentEvents(): LoggedMotionEvent[] {
    return [...this.history];
  }

  /**
   * Clears active actions cleanly on camera stop or disconnect so no stale badges remain open.
   */
  public clearActive(): void {
    this.active.clear();
  }

  public clearAll(): void {
    this.active.clear();
    this.history = [];
  }

  private pushHistory(entry: LoggedMotionEvent): void {
    this.history.unshift(entry);
    if (this.history.length > this.maxEvents) {
      this.history.length = this.maxEvents;
    }
  }
}
