import type { ContinuousMotionState, MotionPoseInput } from "../human/MotionOutputAPI.ts";
import type { MotionFilterProfileName } from "../human/MotionProfiles.ts";
import type { PoseFrame } from "../human/PoseTypes.ts";
import type { DetectorDiagnosticEntry, MotionEvent } from "./MotionEventsAPI.ts";

export interface CalibrationMarker {
  type: "begin" | "complete" | "cancel";
  frameIndex: number;
  timestamp: number;
  playerId: string;
  countdownSeconds?: number;
}

export interface MotionSessionRecording {
  formatVersion: "1.0";
  recordedAtIso: string;
  profile: MotionFilterProfileName;
  resolution: string;
  frameLimitExceeded?: boolean;
  droppedRecordedFrames?: number;
  calibrationMarkers?: CalibrationMarker[];
  frames: MotionPoseInput[];
  events: MotionEvent[];
  diagnostics: DetectorDiagnosticEntry[];
  reportMarkdown?: string;
}

export interface CalibrationTargetPipeline {
  beginManualCalibration: (
    seconds?: number,
    playerId?: string,
    timestamp?: number
  ) => void;
  completeManualCalibration: (playerId?: string) => void;
  cancelManualCalibration: (playerId?: string) => void;
}

export function applyCalibrationMarkersAtIndex(
  markers: readonly CalibrationMarker[] | undefined,
  frameIndex: number,
  pipeline: CalibrationTargetPipeline
): void {
  if (!markers) return;
  for (const m of markers) {
    if (m.frameIndex !== frameIndex) continue;
    if (m.type === "begin") {
      pipeline.beginManualCalibration(
        m.countdownSeconds ?? 3,
        m.playerId,
        m.timestamp
      );
    } else if (m.type === "complete") {
      pipeline.completeManualCalibration(m.playerId);
    } else if (m.type === "cancel") {
      pipeline.cancelManualCalibration(m.playerId);
    }
  }
}

export function replayRecordedSessionSync(
  bundle: MotionSessionRecording,
  motionEngine: {
    reset: () => void;
    setProfile: (profile: MotionFilterProfileName) => void;
    processPoseFrame: (input: MotionPoseInput) => ContinuousMotionState;
  },
  pipeline: CalibrationTargetPipeline & {
    reset: () => void;
    process: (state: ContinuousMotionState) => MotionEvent[];
  }
): MotionEvent[] {
  motionEngine.reset();
  motionEngine.setProfile(bundle.profile);
  pipeline.reset();

  const emitted: MotionEvent[] = [];
  for (let i = 0; i < bundle.frames.length; i++) {
    applyCalibrationMarkersAtIndex(bundle.calibrationMarkers, i, pipeline);
    const state = motionEngine.processPoseFrame(bundle.frames[i]!);
    emitted.push(...pipeline.process(state));
  }
  applyCalibrationMarkersAtIndex(
    bundle.calibrationMarkers,
    bundle.frames.length,
    pipeline
  );
  return emitted;
}

function round4(n: number): number {
  return Number(n.toFixed(4));
}

export const DEFAULT_MAX_RECORDED_FRAMES = 20000;

/**
 * Records normalized pose frames alongside calibration command markers and per-detector
 * diagnostic traces (signedDx, signedVx, scaleRatio, rejectionReason, testStage/subphase)
 * for offline inspection and exact deterministic replay.
 */
export class MotionDiagnosticRecorder {
  private readonly maxFrames: number;
  private readonly maxDiagnostics: number;

  private recording = false;
  private profile: MotionFilterProfileName = "action";
  private resolution = "1280×720";
  private frames: MotionPoseInput[] = [];
  private events: MotionEvent[] = [];
  private diagnostics: DetectorDiagnosticEntry[] = [];
  private calibrationMarkers: CalibrationMarker[] = [];
  private frameLimitExceeded = false;
  private droppedRecordedFrames = 0;
  private contextProvider: () => { testStage: string; testSubphase: string } = () => ({
    testStage: "free",
    testSubphase: "live",
  });

  constructor(maxFrames = DEFAULT_MAX_RECORDED_FRAMES, maxDiagnostics = 10000) {
    this.maxFrames = maxFrames;
    this.maxDiagnostics = maxDiagnostics;
  }

  public isRecording(): boolean {
    return this.recording;
  }

  public getMaxFrames(): number {
    return this.maxFrames;
  }

  public isFrameLimitExceeded(): boolean {
    return this.frameLimitExceeded;
  }

  public getDroppedRecordedFrames(): number {
    return this.droppedRecordedFrames;
  }

  public setContextProvider(
    provider: () => { testStage: string; testSubphase: string }
  ): void {
    this.contextProvider = provider;
  }

  public start(profile: MotionFilterProfileName, resolution: string): void {
    this.recording = true;
    this.profile = profile;
    this.resolution = resolution;
    this.frames = [];
    this.events = [];
    this.diagnostics = [];
    this.calibrationMarkers = [];
    this.frameLimitExceeded = false;
    this.droppedRecordedFrames = 0;
  }

  public stop(): void {
    this.recording = false;
  }

  public clear(): void {
    this.frames = [];
    this.events = [];
    this.diagnostics = [];
    this.calibrationMarkers = [];
    this.frameLimitExceeded = false;
    this.droppedRecordedFrames = 0;
  }

  public getFrameCount(): number {
    return this.frames.length;
  }

  public getDiagnostics(): readonly DetectorDiagnosticEntry[] {
    return this.diagnostics;
  }

  public getCalibrationMarkers(): readonly CalibrationMarker[] {
    return this.calibrationMarkers;
  }

  public recordCalibrationMarker(
    marker: Omit<CalibrationMarker, "frameIndex">
  ): void {
    if (!this.recording) return;
    this.calibrationMarkers.push({
      ...marker,
      frameIndex: this.frames.length,
    });
  }

  public recordPoseFrame(frame: PoseFrame | MotionPoseInput): void {
    if (!this.recording) return;
    if (this.frames.length >= this.maxFrames) {
      // Preserve calibration and initial session frames instead of shifting the head away
      this.frameLimitExceeded = true;
      this.droppedRecordedFrames += 1;
      return;
    }
    this.frames.push({
      timestamp: Number(frame.timestamp.toFixed(2)),
      frameId: frame.frameId,
      mirrored: frame.mirrored,
      aspectRatio: frame.aspectRatio,
      detected: frame.detected,
      status: frame.status,
      landmarks: frame.landmarks.map((lm) => ({
        index: lm.index,
        name: lm.name,
        x: round4(lm.x),
        y: round4(lm.y),
        z: round4(lm.z),
        confidence: round4("confidence" in lm ? lm.confidence : lm.visibility),
      })),
    });
  }

  public recordEvent(event: MotionEvent): void {
    if (!this.recording) return;
    if (this.events.length >= this.maxDiagnostics) {
      this.events.shift();
    }
    this.events.push(event);
  }

  public recordDiagnostic(entry: DetectorDiagnosticEntry): void {
    if (!this.recording) return;
    if (!this.shouldKeepDiagnostic(entry)) return;

    const ctx = this.contextProvider();
    if (this.diagnostics.length >= this.maxDiagnostics) {
      this.diagnostics.shift();
    }
    this.diagnostics.push({
      ...entry,
      testStage: entry.testStage ?? ctx.testStage,
      testSubphase: entry.testSubphase ?? ctx.testSubphase,
    });
  }

  public buildBundle(reportMarkdown?: string): MotionSessionRecording {
    return {
      formatVersion: "1.0",
      recordedAtIso: new Date().toISOString(),
      profile: this.profile,
      resolution: this.resolution,
      frameLimitExceeded: this.frameLimitExceeded,
      droppedRecordedFrames: this.droppedRecordedFrames,
      calibrationMarkers: this.calibrationMarkers,
      frames: this.frames,
      events: this.events,
      diagnostics: this.diagnostics,
      reportMarkdown,
    };
  }

  /**
   * Parses and validates a saved MotionSessionRecording JSON string for deterministic replay.
   */
  public static parseBundle(jsonText: string): MotionSessionRecording {
    const parsed = JSON.parse(jsonText) as Partial<MotionSessionRecording>;
    if (
      !parsed ||
      parsed.formatVersion !== "1.0" ||
      !Array.isArray(parsed.frames)
    ) {
      throw new Error("Invalid recording JSON: missing formatVersion '1.0' or frames array.");
    }
    return {
      formatVersion: "1.0",
      recordedAtIso: parsed.recordedAtIso ?? "",
      profile: parsed.profile ?? "action",
      resolution: parsed.resolution ?? "1280×720",
      frameLimitExceeded: Boolean(parsed.frameLimitExceeded),
      droppedRecordedFrames: parsed.droppedRecordedFrames ?? 0,
      calibrationMarkers: Array.isArray(parsed.calibrationMarkers)
        ? parsed.calibrationMarkers
        : [],
      frames: parsed.frames,
      events: Array.isArray(parsed.events) ? parsed.events : [],
      diagnostics: Array.isArray(parsed.diagnostics) ? parsed.diagnostics : [],
      reportMarkdown: parsed.reportMarkdown,
    };
  }

  private shouldKeepDiagnostic(entry: DetectorDiagnosticEntry): boolean {
    if (entry.decision === "started" || entry.decision === "ended") {
      return true;
    }
    if (
      entry.rejectionReason === "move:confirming" ||
      entry.rejectionReason === "crouch:confirming" ||
      entry.rejectionReason === "reach:confirming" ||
      entry.rejectionReason === "hand:confirming"
    ) {
      return true;
    }
    if (
      entry.rejectionReason === "move:low-vx" ||
      entry.rejectionReason === "move:cooldown" ||
      entry.rejectionReason === "move:other-owner-active"
    ) {
      return true;
    }
    if (entry.rejectionReason === "move:low-dx") {
      return (
        Math.abs(entry.signedVx ?? 0) >= 0.14 ||
        Math.abs(entry.signedDx ?? 0) >= 0.28
      );
    }
    if (entry.action === "CROUCH") {
      return (
        (entry.scaleRatio ?? 1) >= 1.08 ||
        (entry.hipDropNorm ?? 0) >= 0.15 ||
        (entry.shoulderDropNorm ?? 0) >= 0.15 ||
        entry.rejectionReason === "crouch:cooldown"
      );
    }
    if (entry.action === "HAND_RAISE") {
      return (
        (entry.heightAboveShoulderNorm ?? -1) >= 0.12 ||
        entry.rejectionReason === "hand:cooldown"
      );
    }
    if (entry.action === "REACH_LEFT" || entry.action === "REACH_RIGHT") {
      return (
        (entry.reachDxCenterNorm ?? 0) >= 0.55 ||
        entry.rejectionReason === "reach:cooldown"
      );
    }
    return false;
  }
}
