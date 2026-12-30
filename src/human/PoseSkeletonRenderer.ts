import type { PoseFrame, PoseTelemetry } from "./PoseTypes.ts";

/**
 * Standard BlazePose 2D skeleton bone pairs (anatomical indices).
 */
const POSE_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  // Torso
  [11, 12],
  [11, 23],
  [12, 24],
  [23, 24],
  // Left arm & hand reference points (wrist -> pinky/index/thumb)
  [11, 13],
  [13, 15],
  [15, 17],
  [15, 19],
  [15, 21],
  [17, 19],
  // Right arm & hand reference points (wrist -> pinky/index/thumb)
  [12, 14],
  [14, 16],
  [16, 18],
  [16, 20],
  [16, 22],
  [18, 20],
  // Left leg
  [23, 25],
  [25, 27],
  [27, 29],
  [27, 31],
  // Right leg
  [24, 26],
  [26, 28],
  [28, 30],
  [28, 32],
  // Head / shoulders
  [0, 11],
  [0, 12],
];

export class PoseSkeletonRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Could not initialize 2D context for PoseSkeletonRenderer.");
    }
    this.ctx = ctx;
  }

  public render(
    poseFrame: PoseFrame | null,
    telemetry: PoseTelemetry,
    videoEl: HTMLVideoElement | null
  ): void {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const ctx = this.ctx;

    ctx.clearRect(0, 0, w, h);

    if (videoEl && videoEl.readyState >= 2) {
      ctx.save();
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(videoEl, 0, 0, w, h);
      ctx.restore();
    } else {
      ctx.fillStyle = "#0b1120";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "500 14px Inter, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(
        "Human Pose Mode — Click Start Camera to begin live tracking.",
        w / 2,
        h / 2
      );
      ctx.textAlign = "left";
    }

    if (poseFrame && poseFrame.detected && poseFrame.landmarks.length > 0) {
      this.drawConnections(ctx, poseFrame, w, h);
      this.drawLandmarks(ctx, poseFrame, w, h);
    }

    this.drawHud(ctx, telemetry);
  }

  private drawConnections(
    ctx: CanvasRenderingContext2D,
    frame: PoseFrame,
    w: number,
    h: number
  ): void {
    ctx.lineWidth = 3;
    for (const [aIdx, bIdx] of POSE_CONNECTIONS) {
      const a = frame.landmarks[aIdx];
      const b = frame.landmarks[bIdx];
      if (!a || !b) continue;
      if (a.visibility < 0.35 || b.visibility < 0.35) continue;

      const minVis = Math.min(a.visibility, b.visibility);
      ctx.strokeStyle =
        minVis >= 0.7 ? "rgba(34, 197, 94, 0.9)" : "rgba(250, 204, 21, 0.85)";
      ctx.beginPath();
      ctx.moveTo(a.x * w, a.y * h);
      ctx.lineTo(b.x * w, b.y * h);
      ctx.stroke();
    }
  }

  private drawLandmarks(
    ctx: CanvasRenderingContext2D,
    frame: PoseFrame,
    w: number,
    h: number
  ): void {
    for (const lm of frame.landmarks) {
      if (lm.visibility < 0.25) continue;
      const px = lm.x * w;
      const py = lm.y * h;
      const isRight = lm.name.startsWith("right_");
      const isLeft = lm.name.startsWith("left_");

      ctx.fillStyle =
        lm.visibility < 0.5
          ? "#facc15"
          : isRight
            ? "#38bdf8"
            : isLeft
              ? "#f472b6"
              : "#22c55e";

      ctx.beginPath();
      ctx.arc(px, py, 4.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawHud(ctx: CanvasRenderingContext2D, telemetry: PoseTelemetry): void {
    const statusColor =
      telemetry.status === "tracking"
        ? "#22c55e"
        : telemetry.status === "reacquiring"
          ? "#facc15"
          : telemetry.status === "lost"
            ? "#ef4444"
            : "#94a3b8";

    ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
    ctx.fillRect(10, 10, 290, 52);

    ctx.fillStyle = statusColor;
    ctx.font = "700 13px Inter, system-ui, sans-serif";
    ctx.fillText(`POSE: ${telemetry.status.toUpperCase()}`, 20, 30);

    ctx.fillStyle = "#e2e8f0";
    ctx.font = "500 12px Inter, system-ui, sans-serif";
    ctx.fillText(
      `FPS: ${telemetry.fps} | Pose: ${telemetry.processingTimeMs.toFixed(1)}ms | Drop: ${telemetry.droppedFrames}`,
      20,
      49
    );
  }
}
