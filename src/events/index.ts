import { CrouchDetector } from "./CrouchDetector.ts";
import { HandRaiseDetector } from "./HandRaiseDetector.ts";
import type { ActionDetectorFactory } from "./MotionEventsAPI.ts";
import {
  createMoveLeftDetector,
  createMoveRightDetector,
} from "./MoveDetector.ts";
import { createReachDetectorFactories } from "./ReachDetector.ts";

/**
 * Returns the standard Phase 6 (Steps 2-4) detector factories:
 * HAND_RAISE, REACH_LEFT, REACH_RIGHT, MOVE_LEFT, MOVE_RIGHT, CROUCH.
 */
export function createStandardMotionDetectorFactories(): ActionDetectorFactory[] {
  const [reachLeftFactory, reachRightFactory] = createReachDetectorFactories();
  return [
    () => new HandRaiseDetector(),
    reachLeftFactory,
    reachRightFactory,
    (_thresholds, postureRef) => createMoveLeftDetector(postureRef),
    (_thresholds, postureRef) => createMoveRightDetector(postureRef),
    (_thresholds, postureRef) => new CrouchDetector(postureRef),
  ];
}
