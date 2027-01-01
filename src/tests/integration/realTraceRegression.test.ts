import { describe, expect, it } from "vitest";
import { createStandardMotionDetectorFactories } from "../../events/index.ts";
import type { MotionEvent } from "../../events/MotionEventsAPI.ts";
import { MovementEventDispatcher } from "../../events/MovementEventDispatcher.ts";
import { MovementEventPipeline } from "../../events/MovementEventPipeline.ts";
import { MotionEngine } from "../../human/MotionEngine.ts";
import type { MotionPoseInput } from "../../human/MotionOutputAPI.ts";
import { POSE_LANDMARK_NAMES } from "../../human/PoseTypes.ts";
import rawBundle from "../fixtures/realTraceSnippets.json";

interface CompactFrame {
  t: number;
  id: number;
  m: number;
  d: number;
  s: MotionPoseInput["status"];
  w: number;
  h: number;
  lm: number[][];
}

function inflateFrame(cf: CompactFrame, tsOverride?: number): MotionPoseInput {
  return {
    timestamp: tsOverride ?? cf.t,
    frameId: cf.id,
    mirrored: cf.m === 1,
    aspectRatio: Number((cf.w / cf.h).toFixed(6)),
    detected: cf.d === 1,
    status: cf.s,
    landmarks: cf.lm.map(([x, y, z, confidence], idx) => ({
      index: idx,
      name: POSE_LANDMARK_NAMES[idx]!,
      x: x!,
      y: y!,
      z: z!,
      confidence: confidence!,
    })),
  };
}

function replaySnippet(windowFrames: CompactFrame[]): MotionEvent[] {
  const engine = new MotionEngine({
    profile: rawBundle.profile as "action" | "balanced" | "raw",
  });
  const dispatcher = new MovementEventDispatcher();
  const pipeline = new MovementEventPipeline(
    dispatcher,
    createStandardMotionDetectorFactories()
  );

  const started: MotionEvent[] = [];
  pipeline.beginManualCalibration(6, "player-1", rawBundle.calibBeginTs);

  for (const cf of rawBundle.calibration as CompactFrame[]) {
    const state = engine.processPoseFrame(inflateFrame(cf));
    for (const evt of pipeline.process(state)) {
      if (evt.phase === "started") started.push(evt);
    }
  }
  pipeline.completeManualCalibration("player-1");

  const calibEndTs =
    (rawBundle.calibration[rawBundle.calibration.length - 1] as CompactFrame).t + 33;
  const dt = windowFrames[0]!.t - calibEndTs;

  for (const cf of windowFrames) {
    const state = engine.processPoseFrame(
      inflateFrame(cf, Number((cf.t - dt).toFixed(2)))
    );
    for (const evt of pipeline.process(state)) {
      if (evt.phase === "started") started.push(evt);
    }
  }

  return started;
}

describe("Real Camera Trace Regression (MacBook Air 1280x720 excerpts)", () => {
  it("detects HAND_RAISE during fast overhead arm sweep without false REACH_RIGHT (300ms REACH confirm)", () => {
    const evs = replaySnippet(
      rawBundle.windows.handRaiseAndSweep as CompactFrame[]
    );
    expect(evs.map((e) => e.action)).toEqual(["HAND_RAISE"]);
  });

  it("detects real lower-extension REACH_LEFT that previously failed under 0.95*k/0.55*k thresholds", () => {
    const evs = replaySnippet(rawBundle.windows.reachLeftLow as CompactFrame[]);
    expect(evs.map((e) => e.action)).toEqual(["REACH_LEFT"]);
  });

  it("detects slower real MOVE_LEFT step & return without false CROUCH (0.16*k vx + 0.80 shoulderDrop)", () => {
    const evs = replaySnippet(rawBundle.windows.moveLeftSlow as CompactFrame[]);
    expect(evs.map((e) => e.action)).toEqual(["MOVE_LEFT", "MOVE_RIGHT"]);
    expect(evs.some((e) => e.action === "CROUCH")).toBe(false);
  });

  it("detects wide MOVE_RIGHT step lunge & return with zero false CROUCH dips", () => {
    const evs = replaySnippet(
      rawBundle.windows.moveRightLunge as CompactFrame[]
    );
    expect(evs.map((e) => e.action)).toEqual(["MOVE_RIGHT", "MOVE_LEFT"]);
    expect(evs.some((e) => e.action === "CROUCH")).toBe(false);
  });

  it("detects genuine deep CROUCH cleanly with zero false lateral MOVE events", () => {
    const evs = replaySnippet(rawBundle.windows.crouchReal as CompactFrame[]);
    expect(evs.map((e) => e.action)).toEqual(["CROUCH"]);
  });

  it("ignores forward camera approach & 4.5s natural idle excerpt with zero false events", () => {
    const approachEvs = replaySnippet(
      rawBundle.windows.approachStep as CompactFrame[]
    );
    const naturalEvs = replaySnippet(
      rawBundle.windows.naturalIdle as CompactFrame[]
    );
    expect(approachEvs).toEqual([]);
    expect(naturalEvs).toEqual([]);
  });
});
