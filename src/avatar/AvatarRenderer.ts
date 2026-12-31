import type { PoseLandmarkName } from "../human/PoseTypes.ts";
import type { AvatarJointPoint, AvatarPoseFrame } from "./AvatarTypes.ts";

interface BoneSpec {
  from: PoseLandmarkName;
  to: PoseLandmarkName;
  color: string;
  width: number;
}

const LEFT_COLOR = "#f472b6"; // Coral/pink for anatomical left
const RIGHT_COLOR = "#38bdf8"; // Sky blue for anatomical right
const TORSO_COLOR = "#22c55e"; // Emerald green for torso/core

const STICKMAN_BONES: readonly BoneSpec[] = [
  // Torso frame
  { from: "left_shoulder", to: "right_shoulder", color: TORSO_COLOR, width: 5 },
  { from: "left_shoulder", to: "left_hip", color: TORSO_COLOR, width: 4 },
  { from: "right_shoulder", to: "right_hip", color: TORSO_COLOR, width: 4 },
  { from: "left_hip", to: "right_hip", color: TORSO_COLOR, width: 5 },
  // Left arm + hand reference (wrist -> index/pinky/thumb)
  { from: "left_shoulder", to: "left_elbow", color: LEFT_COLOR, width: 5 },
  { from: "left_elbow", to: "left_wrist", color: LEFT_COLOR, width: 4.5 },
  { from: "left_wrist", to: "left_index", color: LEFT_COLOR, width: 2.5 },
  { from: "left_wrist", to: "left_pinky", color: LEFT_COLOR, width: 2.5 },
  { from: "left_wrist", to: "left_thumb", color: LEFT_COLOR, width: 2.5 },
  { from: "left_index", to: "left_pinky", color: LEFT_COLOR, width: 2 },
  // Right arm + hand reference (wrist -> index/pinky/thumb)
  { from: "right_shoulder", to: "right_elbow", color: RIGHT_COLOR, width: 5 },
  { from: "right_elbow", to: "right_wrist", color: RIGHT_COLOR, width: 4.5 },
  { from: "right_wrist", to: "right_index", color: RIGHT_COLOR, width: 2.5 },
  { from: "right_wrist", to: "right_pinky", color: RIGHT_COLOR, width: 2.5 },
  { from: "right_wrist", to: "right_thumb", color: RIGHT_COLOR, width: 2.5 },
  { from: "right_index", to: "right_pinky", color: RIGHT_COLOR, width: 2 },
  // Left leg & foot
  { from: "left_hip", to: "left_knee", color: LEFT_COLOR, width: 5 },
  { from: "left_knee", to: "left_ankle", color: LEFT_COLOR, width: 4.5 },
  { from: "left_ankle", to: "left_foot_index", color: LEFT_COLOR, width: 3 },
  // Right leg & foot
  { from: "right_hip", to: "right_knee", color: RIGHT_COLOR, width: 5 },
  { from: "right_knee", to: "right_ankle", color: RIGHT_COLOR, width: 4.5 },
  { from: "right_ankle", to: "right_foot_index", color: RIGHT_COLOR, width: 3 },
];

/**
 * Crisp 2D Canvas geometric stickman renderer driven strictly by AvatarPoseFrame.
 */
export class AvatarRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Could not initialize 2D context for AvatarRenderer.");
    }
    this.ctx = ctx;
  }

  public renderIdle(): void {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const ctx = this.ctx;

    this.drawStage(ctx, w, h);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "500 13px Inter, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Avatar Mirror — Waiting for MotionOutputAPI...", w / 2, h / 2);
    ctx.textAlign = "left";
  }

  public render(pose: AvatarPoseFrame, renderTimeMs: number): void {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const ctx = this.ctx;

    this.drawStage(ctx, w, h);

    if (pose.trackingStatus === "lost" && pose.freshJointCount === 0 && pose.heldJointCount === 0) {
      this.drawHud(ctx, pose, renderTimeMs);
      ctx.fillStyle = "#f87171";
      ctx.font = "600 14px Inter, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("Body Lost — Step back into camera view", w / 2, h / 2);
      ctx.textAlign = "left";
      return;
    }

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Draw spine + neck
    this.drawTorsoSpineAndNeck(ctx, pose);

    // Draw bones
    for (const bone of STICKMAN_BONES) {
      const a = pose.joints[bone.from];
      const b = pose.joints[bone.to];
      if (!a || !b) continue;
      this.drawBone(ctx, a, b, bone.color, bone.width);
    }

    // Draw head circle
    if (pose.headCenter) {
      const nose = pose.joints.nose;
      const headAlpha = nose ? nose.alpha : 0.75;
      ctx.save();
      ctx.globalAlpha = headAlpha;
      ctx.fillStyle = "rgba(34, 197, 94, 0.16)";
      ctx.strokeStyle = TORSO_COLOR;
      ctx.lineWidth = 4;
      ctx.setLineDash(nose && !nose.fresh ? [4, 4] : []);
      ctx.beginPath();
      ctx.arc(pose.headCenter.x, pose.headCenter.y, pose.headRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Draw joint circles
    for (const joint of Object.values(pose.joints)) {
      if (!joint) continue;
      if (joint.name === "nose" || joint.name === "left_ear" || joint.name === "right_ear") {
        continue;
      }
      const color = joint.name.startsWith("left_")
        ? LEFT_COLOR
        : joint.name.startsWith("right_")
          ? RIGHT_COLOR
          : TORSO_COLOR;

      ctx.save();
      ctx.globalAlpha = joint.alpha;
      ctx.fillStyle = "#0f172a";
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(joint.x, joint.y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
    this.drawHud(ctx, pose, renderTimeMs);
  }

  private drawTorsoSpineAndNeck(
    ctx: CanvasRenderingContext2D,
    pose: AvatarPoseFrame
  ): void {
    const lS = pose.joints.left_shoulder;
    const rS = pose.joints.right_shoulder;
    const lH = pose.joints.left_hip;
    const rH = pose.joints.right_hip;
    if (!lS || !rS) return;

    const shoulderMid: AvatarJointPoint = {
      name: "nose",
      x: (lS.x + rS.x) / 2,
      y: (lS.y + rS.y) / 2,
      alpha: Math.min(lS.alpha, rS.alpha),
      fresh: lS.fresh && rS.fresh,
    };

    if (lH && rH) {
      const hipMid: AvatarJointPoint = {
        name: "nose",
        x: (lH.x + rH.x) / 2,
        y: (lH.y + rH.y) / 2,
        alpha: Math.min(lH.alpha, rH.alpha),
        fresh: lH.fresh && rH.fresh,
      };
      this.drawBone(ctx, shoulderMid, hipMid, TORSO_COLOR, 4);
    }

    if (pose.headCenter) {
      const neckTop: AvatarJointPoint = {
        name: "nose",
        x: pose.headCenter.x,
        y: pose.headCenter.y + pose.headRadius,
        alpha: shoulderMid.alpha,
        fresh: shoulderMid.fresh,
      };
      this.drawBone(ctx, shoulderMid, neckTop, TORSO_COLOR, 3.5);
    }
  }

  private drawBone(
    ctx: CanvasRenderingContext2D,
    a: AvatarJointPoint,
    b: AvatarJointPoint,
    color: string,
    width: number
  ): void {
    ctx.save();
    ctx.globalAlpha = Math.min(a.alpha, b.alpha);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(!a.fresh || !b.fresh ? [5, 4] : []);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
  }

  private drawStage(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number
  ): void {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#0b1120";
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = "rgba(148, 163, 184, 0.1)";
    ctx.lineWidth = 1;
    const step = 48;
    for (let x = step; x < w; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = step; y < h; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Subtle floor reference line
    ctx.strokeStyle = "rgba(56, 189, 248, 0.22)";
    ctx.beginPath();
    ctx.moveTo(16, h * 0.92);
    ctx.lineTo(w - 16, h * 0.92);
    ctx.stroke();
  }

  private drawHud(
    ctx: CanvasRenderingContext2D,
    pose: AvatarPoseFrame,
    renderTimeMs: number
  ): void {
    const statusColor =
      pose.trackingStatus === "tracking"
        ? "#22c55e"
        : pose.trackingStatus === "reacquiring"
          ? "#facc15"
          : pose.trackingStatus === "lost"
            ? "#ef4444"
            : "#94a3b8";

    ctx.fillStyle = "rgba(15, 23, 42, 0.82)";
    ctx.fillRect(10, 10, 290, 52);

    ctx.fillStyle = statusColor;
    ctx.font = "700 13px Inter, system-ui, sans-serif";
    const statusLabel = pose.reacquireBlendActive
      ? `${pose.trackingStatus.toUpperCase()} (BLEND)`
      : pose.trackingStatus.toUpperCase();
    ctx.fillText(`AVATAR MIRROR: ${statusLabel}`, 20, 30);

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "500 11px Inter, system-ui, sans-serif";
    ctx.fillText(
      `Left: Pink • Right: Blue • Render: ${renderTimeMs.toFixed(2)}ms`,
      20,
      49
    );
  }
}
