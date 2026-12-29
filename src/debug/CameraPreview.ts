import type { TelemetrySnapshot } from "../core/TrackingState.ts";

interface TrailPoint {
  x: number;
  y: number;
  t: number;
}

export class CameraPreview {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private trail: TrailPoint[] = [];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Could not initialize 2D context for CameraPreview.");
    }
    this.ctx = ctx;
  }

  public clearTrail(): void {
    this.trail = [];
  }

  public render(
    snapshot: TelemetrySnapshot,
    videoEl: HTMLVideoElement | null,
    simulationActive: boolean
  ): void {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const ctx = this.ctx;

    ctx.clearRect(0, 0, w, h);

    if (simulationActive) {
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(0, 0, w, h);
      this.drawGrid(ctx, w, h);
      ctx.fillStyle = "#fbbf24";
      ctx.font = "600 13px Inter, system-ui, sans-serif";
      ctx.fillText("SIMULATED INPUT (NOT REAL CAMERA CV)", 14, 24);
    } else if (videoEl && videoEl.readyState >= 2) {
      ctx.save();
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(videoEl, 0, 0, w, h);
      ctx.restore();
    } else {
      ctx.fillStyle = "#0b1120";
      ctx.fillRect(0, 0, w, h);
      this.drawGrid(ctx, w, h);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "500 14px Inter, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("Camera is stopped. Start Camera or enable Simulation.", w / 2, h / 2);
      ctx.textAlign = "left";
    }

    const { enrollment, state } = snapshot;

    // Draw enrollment target zone ONLY while enrolling (disappears once TRACKING)
    if (!simulationActive && enrollment.phase !== "TRACKING" && enrollment.phase !== "IDLE") {
      const tz = enrollment.targetZone;
      const zx = tz.x * w;
      const zy = tz.y * h;
      const zw = tz.width * w;
      const zh = tz.height * h;

      ctx.save();
      ctx.strokeStyle = enrollment.candidateDetected ? "#22c55e" : "#38bdf8";
      ctx.lineWidth = 3;
      ctx.setLineDash([8, 6]);
      ctx.strokeRect(zx, zy, zw, zh);
      ctx.setLineDash([]);

      // Semi-transparent label banner
      ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
      ctx.fillRect(zx, Math.max(0, zy - 26), Math.min(zw, 220), 22);
      ctx.fillStyle = "#f8fafc";
      ctx.font = "600 11px Inter, system-ui, sans-serif";
      ctx.fillText("TARGET ENROLLMENT ZONE", zx + 6, Math.max(15, zy - 11));

      // Sampling progress bar inside bottom of target zone
      if (enrollment.progress > 0) {
        ctx.fillStyle = "rgba(15, 23, 42, 0.8)";
        ctx.fillRect(zx + 6, zy + zh - 14, zw - 12, 8);
        ctx.fillStyle = "#22c55e";
        ctx.fillRect(
          zx + 6,
          zy + zh - 14,
          (zw - 12) * Math.min(1, enrollment.progress),
          8
        );
      }

      if (enrollment.candidateBbox) {
        const cb = enrollment.candidateBbox;
        ctx.strokeStyle = "#facc15";
        ctx.lineWidth = 2;
        ctx.strokeRect(cb.x * w, cb.y * h, cb.width * w, cb.height * h);
      }
      ctx.restore();
    }

    // Draw active tracking overlay across entire frame
    if (state.detected && state.bbox) {
      const bx = state.bbox.x * w;
      const by = state.bbox.y * h;
      const bw = state.bbox.width * w;
      const bh = state.bbox.height * h;
      const cx = state.x * w;
      const cy = state.y * h;

      this.trail.push({ x: cx, y: cy, t: performance.now() });
      const cutoff = performance.now() - 1200;
      this.trail = this.trail.filter((p) => p.t >= cutoff);

      // Motion trail
      if (this.trail.length > 1) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(this.trail[0]!.x, this.trail[0]!.y);
        for (let i = 1; i < this.trail.length; i++) {
          ctx.lineTo(this.trail[i]!.x, this.trail[i]!.y);
        }
        ctx.strokeStyle = "rgba(56, 189, 248, 0.65)";
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.restore();
      }

      // Bounding box
      ctx.save();
      ctx.strokeStyle = state.isReacquired ? "#a855f7" : "#22c55e";
      ctx.lineWidth = 2.5;
      ctx.strokeRect(bx, by, bw, bh);

      // Center reticle
      ctx.fillStyle = "#f43f5e";
      ctx.beginPath();
      ctx.arc(cx, cy, 5, 0, Math.PI * 2);
      ctx.fill();

      // Label tag
      const tag = `${state.label ?? "Object"} (${Math.round(state.confidence * 100)}%)`;
      ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
      ctx.fillRect(bx, Math.max(0, by - 22), Math.max(120, tag.length * 7), 20);
      ctx.fillStyle = "#f8fafc";
      ctx.font = "600 11px Inter, system-ui, sans-serif";
      ctx.fillText(tag, bx + 6, Math.max(14, by - 8));
      ctx.restore();
    } else if (state.status === "lost" || state.status === "reacquiring") {
      ctx.save();
      ctx.fillStyle =
        state.status === "reacquiring"
          ? "rgba(245, 158, 11, 0.88)"
          : "rgba(239, 68, 68, 0.88)";
      ctx.fillRect(14, h - 42, 290, 28);
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 12px Inter, system-ui, sans-serif";
      ctx.fillText(
        state.status === "reacquiring"
          ? "REACQUIRING — Verifying candidate..."
          : "LOST — Searching full frame...",
        24,
        h - 24
      );
      ctx.restore();
    }
  }

  private drawGrid(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    ctx.save();
    ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
    ctx.lineWidth = 1;
    for (let x = 40; x < w; x += 40) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 40; y < h; y += 40) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    ctx.restore();
  }
}
