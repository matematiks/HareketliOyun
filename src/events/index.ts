import { CrouchDetector } from "./CrouchDetector.ts";
import { HandRaiseDetector } from "./HandRaiseDetector.ts";
import type { ActionDetectorFactory } from "./MotionEventsAPI.ts";
import { createMoveDetectorFactories } from "./MoveDetector.ts";
import {
  createReachLeftDetector,
  createReachRightDetector,
} from "./ReachDetector.ts";

/**
 * Returns the standard Phase 6 (Steps 2-4) detector factories:
 * HAND_RAISE, REACH_LEFT, REACH_RIGHT, MOVE_LEFT, MOVE_RIGHT, CROUCH.
 */
export function createStandardMotionDetectorFactories(): ActionDetectorFactory[] {
  return [
    () => new HandRaiseDetector(),
    () => createReachLeftDetector(),
    () => createReachRightDetector(),
    ...createMoveDetectorFactories(),
    () => new CrouchDetector(),
  ];
}
