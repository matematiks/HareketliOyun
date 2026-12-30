export interface AcquiredFrame {
  imageData: ImageData;
  width: number;
  height: number;
  timestamp: number;
  frameId: number;
  mirrored: boolean;
}

type VideoFrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (
    callback: (now: DOMHighResTimeStamp, metadata: { mediaTime: number }) => void
  ) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

export class FrameProvider {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private rafHandle: number | null = null;
  private vfcHandle: number | null = null;
  private activeVideo: HTMLVideoElement | null = null;
  private running = false;
  private loopGeneration = 0;
  private frameCounter = 0;
  private processingWidth: number;
  private processingHeight: number;

  constructor(processingWidth = 320, processingHeight = 240) {
    this.processingWidth = processingWidth;
    this.processingHeight = processingHeight;
  }

  private ensureContext(): CanvasRenderingContext2D {
    if (!this.canvas) {
      this.canvas = document.createElement("canvas");
      this.canvas.width = this.processingWidth;
      this.canvas.height = this.processingHeight;
    }
    if (!this.ctx) {
      const ctx = this.canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) {
        throw new Error("Unable to acquire 2D context for FrameProvider.");
      }
      this.ctx = ctx;
    }
    return this.ctx;
  }

  public setProcessingSize(width: number, height: number): void {
    this.processingWidth = width;
    this.processingHeight = height;
    if (this.canvas) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  /**
   * Acquires a mirrored frame from the video element in top-left normalized space.
   * Mirroring here ensures all downstream CV layers share the exact same coordinate convention as the mirrored preview.
   */
  public captureMirroredFrame(
    video: HTMLVideoElement,
    timestamp: number
  ): AcquiredFrame | null {
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      return null;
    }

    const ctx = this.ensureContext();
    const w = this.processingWidth;
    const h = this.processingHeight;
    ctx.save();
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, w, h);
    ctx.restore();

    const imageData = ctx.getImageData(0, 0, w, h);
    this.frameCounter += 1;

    return {
      imageData,
      width: w,
      height: h,
      timestamp,
      frameId: this.frameCounter,
      mirrored: true,
    };
  }

  public startLoop(
    video: HTMLVideoElement,
    onFrame: (frame: AcquiredFrame) => void
  ): void {
    this.stopLoop(video);
    this.running = true;
    this.loopGeneration += 1;
    const myGen = this.loopGeneration;
    this.activeVideo = video;
    const vfcVideo = video as VideoFrameCallbackVideo;

    if (typeof vfcVideo.requestVideoFrameCallback === "function") {
      const tickVfc = (now: DOMHighResTimeStamp) => {
        if (!this.running || myGen !== this.loopGeneration) return;
        const frame = this.captureMirroredFrame(video, now);
        if (frame) {
          onFrame(frame);
        }
        if (!this.running || myGen !== this.loopGeneration) return;
        this.vfcHandle = vfcVideo.requestVideoFrameCallback!(tickVfc);
      };
      this.vfcHandle = vfcVideo.requestVideoFrameCallback(tickVfc);
    } else {
      const tickRaf = (now: DOMHighResTimeStamp) => {
        if (!this.running || myGen !== this.loopGeneration) return;
        const frame = this.captureMirroredFrame(video, now);
        if (frame) {
          onFrame(frame);
        }
        if (!this.running || myGen !== this.loopGeneration) return;
        this.rafHandle = requestAnimationFrame(tickRaf);
      };
      this.rafHandle = requestAnimationFrame(tickRaf);
    }
  }

  public stopLoop(video?: HTMLVideoElement | null): void {
    this.running = false;
    this.loopGeneration += 1;
    if (this.rafHandle !== null) {
      cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }
    const targetVideo = video ?? this.activeVideo;
    const vfcVideo = targetVideo as VideoFrameCallbackVideo | undefined | null;
    if (
      this.vfcHandle !== null &&
      vfcVideo &&
      typeof vfcVideo.cancelVideoFrameCallback === "function"
    ) {
      vfcVideo.cancelVideoFrameCallback(this.vfcHandle);
    }
    this.vfcHandle = null;
    this.activeVideo = null;
  }

  public nextSyntheticFrameId(): number {
    this.frameCounter += 1;
    return this.frameCounter;
  }
}
