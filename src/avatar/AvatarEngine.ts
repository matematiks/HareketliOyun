import type { ContinuousMotionState } from "../human/MotionOutputAPI.ts";
import { AvatarPoseMapper } from "./AvatarPoseMapper.ts";
import { AvatarRenderer } from "./AvatarRenderer.ts";
import type { AvatarMapperConfig, AvatarMode, AvatarPoseFrame } from "./AvatarTypes.ts";

/**
 * Avatar Engine consuming ONLY MotionOutputAPI (ContinuousMotionState).
 * Completely independent from CameraManager, HTMLVideoElement, and MediaPipe.
 */
export class AvatarEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly mapper: AvatarPoseMapper;
  private readonly renderer: AvatarRenderer;
  private mode: AvatarMode = "mirror";
  private lastMappedPose: AvatarPoseFrame | null = null;
  private lastRenderTimeMs = 0;

  constructor(
    canvas: HTMLCanvasElement,
    mapperConfig?: Partial<AvatarMapperConfig>
  ) {
    this.canvas = canvas;
    this.mapper = new AvatarPoseMapper(mapperConfig);
    this.renderer = new AvatarRenderer(canvas);
  }

  public getMode(): AvatarMode {
    return this.mode;
  }

  public setMode(mode: AvatarMode): void {
    this.mode = mode;
  }

  public getLastMappedPose(): AvatarPoseFrame | null {
    return this.lastMappedPose;
  }

  public getLastRenderTimeMs(): number {
    return this.lastRenderTimeMs;
  }

  public update(motionState: ContinuousMotionState): AvatarPoseFrame {
    const t0 = performance.now();
    const mapped = this.mapper.map(
      motionState,
      this.canvas.width,
      this.canvas.height
    );
    this.lastMappedPose = mapped;
    this.renderer.render(mapped, this.lastRenderTimeMs);
    this.lastRenderTimeMs = Number((performance.now() - t0).toFixed(3));
    return mapped;
  }

  public renderIdle(): void {
    this.renderer.renderIdle();
  }

  public reset(): void {
    this.mapper.reset();
    this.lastMappedPose = null;
    this.lastRenderTimeMs = 0;
    this.renderer.renderIdle();
  }
}
