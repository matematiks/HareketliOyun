import type {
  MotionActionType,
  MotionEvent,
  MotionEventListener,
} from "./MotionEventsAPI.ts";

/**
 * Pure, game-agnostic MotionEvent subscription & distribution bus.
 */
export class MovementEventDispatcher {
  private listeners = new Set<MotionEventListener>();
  private actionListeners = new Map<MotionActionType, Set<MotionEventListener>>();

  public subscribe(listener: MotionEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public subscribeAction(
    action: MotionActionType,
    listener: MotionEventListener
  ): () => void {
    let set = this.actionListeners.get(action);
    if (!set) {
      set = new Set();
      this.actionListeners.set(action, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.actionListeners.delete(action);
      }
    };
  }

  public dispatch(event: MotionEvent): void {
    for (const listener of [...this.listeners]) {
      listener(event);
    }
    const scoped = this.actionListeners.get(event.action);
    if (scoped) {
      for (const listener of [...scoped]) {
        listener(event);
      }
    }
  }

  public dispatchAll(events: readonly MotionEvent[]): void {
    for (const event of events) {
      this.dispatch(event);
    }
  }

  public clear(): void {
    this.listeners.clear();
    this.actionListeners.clear();
  }
}
