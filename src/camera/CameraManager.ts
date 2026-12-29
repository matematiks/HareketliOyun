import { resolutionToDimensions, type ResolutionPreset } from "../core/TrackingConfig.ts";

export interface CameraStatus {
  active: boolean;
  permissionState: "unknown" | "granted" | "denied" | "unavailable";
  width: number;
  height: number;
  deviceLabel: string | null;
  errorMessage: string | null;
}

export class CameraManager {
  private stream: MediaStream | null = null;
  private videoElement: HTMLVideoElement | null = null;
  private status: CameraStatus = {
    active: false,
    permissionState: "unknown",
    width: 0,
    height: 0,
    deviceLabel: null,
    errorMessage: null,
  };

  public getStatus(): CameraStatus {
    return { ...this.status };
  }

  public getVideoElement(): HTMLVideoElement | null {
    return this.videoElement;
  }

  public async start(
    videoElement: HTMLVideoElement,
    resolution: ResolutionPreset = "640x480"
  ): Promise<CameraStatus> {
    this.stop();

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      this.status = {
        active: false,
        permissionState: "unavailable",
        width: 0,
        height: 0,
        deviceLabel: null,
        errorMessage:
          "Camera API (navigator.mediaDevices.getUserMedia) is unavailable in this browser or context.",
      };
      return this.getStatus();
    }

    const { width, height } = resolutionToDimensions(resolution);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: "user",
          width: { ideal: width },
          height: { ideal: height },
          frameRate: { ideal: 60, min: 24 },
        },
      });

      this.stream = stream;
      this.videoElement = videoElement;
      videoElement.srcObject = stream;
      videoElement.playsInline = true;
      videoElement.muted = true;

      await videoElement.play();

      const track = stream.getVideoTracks()[0];
      const settings = track?.getSettings();

      this.status = {
        active: true,
        permissionState: "granted",
        width: videoElement.videoWidth || settings?.width || width,
        height: videoElement.videoHeight || settings?.height || height,
        deviceLabel: track?.label || "Default Camera",
        errorMessage: null,
      };
      return this.getStatus();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to access camera.";
      const isDenied =
        err instanceof DOMException &&
        (err.name === "NotAllowedError" || err.name === "PermissionDeniedError");

      this.status = {
        active: false,
        permissionState: isDenied ? "denied" : "unavailable",
        width: 0,
        height: 0,
        deviceLabel: null,
        errorMessage: message,
      };
      return this.getStatus();
    }
  }

  public stop(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.videoElement) {
      this.videoElement.pause();
      this.videoElement.srcObject = null;
      this.videoElement = null;
    }
    this.status = {
      active: false,
      permissionState: this.status.permissionState,
      width: 0,
      height: 0,
      deviceLabel: null,
      errorMessage: null,
    };
  }
}
