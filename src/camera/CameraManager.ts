import { resolutionToDimensions, type ResolutionPreset } from "../core/TrackingConfig.ts";

export type CameraConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "disconnected"
  | "error";

export interface CameraStatus {
  active: boolean;
  connectionState: CameraConnectionState;
  permissionState: "unknown" | "granted" | "denied" | "unavailable";
  framingMode: "fixed";
  width: number;
  height: number;
  deviceId: string | null;
  deviceLabel: string | null;
  errorMessage: string | null;
}

export interface CameraDeviceInfo {
  deviceId: string;
  label: string;
  groupId: string;
}

export type CameraStatusListener = (status: CameraStatus) => void;
export type CameraDevicesListener = (devices: CameraDeviceInfo[]) => void;

export class CameraManager {
  private stream: MediaStream | null = null;
  private videoElement: HTMLVideoElement | null = null;
  private activeTrack: MediaStreamTrack | null = null;
  private activeResolution: ResolutionPreset = "640x480";
  private devices: CameraDeviceInfo[] = [];
  private requestSerial = 0;
  private deviceChangeListening = false;

  private statusListeners = new Set<CameraStatusListener>();
  private devicesListeners = new Set<CameraDevicesListener>();

  private status: CameraStatus = {
    active: false,
    connectionState: "idle",
    permissionState: "unknown",
    framingMode: "fixed",
    width: 0,
    height: 0,
    deviceId: null,
    deviceLabel: null,
    errorMessage: null,
  };

  private readonly handleTrackEnded = (): void => {
    // Only react if this manager still considers itself active.
    if (!this.status.active && !this.stream) return;
    this.releaseStreamAndVideo();
    this.setStatus({
      active: false,
      connectionState: "disconnected",
      permissionState: this.status.permissionState,
      framingMode: "fixed",
      width: 0,
      height: 0,
      deviceId: null,
      deviceLabel: null,
      errorMessage: "Camera disconnected (stream ended).",
    });
    void this.listDevices();
  };

  private readonly handleDeviceChange = (): void => {
    void this.onSystemDevicesChanged();
  };

  constructor() {
    this.ensureDeviceChangeListener();
  }

  public getStatus(): CameraStatus {
    return { ...this.status };
  }

  public getDevices(): CameraDeviceInfo[] {
    return this.devices.map((d) => ({ ...d }));
  }

  public getVideoElement(): HTMLVideoElement | null {
    return this.videoElement;
  }

  public subscribeStatus(listener: CameraStatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.getStatus());
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  public subscribeDevices(listener: CameraDevicesListener): () => void {
    this.devicesListeners.add(listener);
    listener(this.getDevices());
    return () => {
      this.devicesListeners.delete(listener);
    };
  }

  public async listDevices(): Promise<CameraDeviceInfo[]> {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.enumerateDevices !== "function"
    ) {
      this.devices = [];
      this.emitDevices();
      return [];
    }

    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      let cameraIndex = 0;
      this.devices = all
        .filter((d) => d.kind === "videoinput")
        .map((d) => {
          cameraIndex += 1;
          return {
            deviceId: d.deviceId,
            label: d.label.trim() || `Camera ${cameraIndex}`,
            groupId: d.groupId,
          };
        });
    } catch {
      this.devices = [];
    }

    this.emitDevices();
    return this.getDevices();
  }

  public async start(
    videoElement: HTMLVideoElement,
    resolution: ResolutionPreset = "640x480",
    deviceId?: string | null
  ): Promise<CameraStatus> {
    this.ensureDeviceChangeListener();
    const mySerial = ++this.requestSerial;
    this.activeResolution = resolution;

    // Always release any existing stream before opening a new one.
    this.releaseStreamAndVideo();

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      return this.setStatus({
        active: false,
        connectionState: "error",
        permissionState: "unavailable",
        framingMode: "fixed",
        width: 0,
        height: 0,
        deviceId: null,
        deviceLabel: null,
        errorMessage:
          "Camera API (navigator.mediaDevices.getUserMedia) is unavailable in this browser or context.",
      });
    }

    this.setStatus({
      ...this.status,
      active: false,
      connectionState: "connecting",
      width: 0,
      height: 0,
      errorMessage: null,
    });

    const { width, height } = resolutionToDimensions(resolution);
    const trimmedDeviceId = deviceId?.trim() || "";
    const videoConstraints: MediaTrackConstraints = trimmedDeviceId
      ? {
          deviceId: { exact: trimmedDeviceId },
          width: { ideal: width },
          height: { ideal: height },
          frameRate: { ideal: 60, min: 24 },
        }
      : {
          facingMode: "user",
          width: { ideal: width },
          height: { ideal: height },
          frameRate: { ideal: 60, min: 24 },
        };

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: videoConstraints,
      });

      // Discard stale stream if stop() or a newer start() happened while awaiting.
      if (mySerial !== this.requestSerial) {
        this.stopStreamTracks(stream);
        return this.getStatus();
      }

      this.stream = stream;
      this.videoElement = videoElement;
      videoElement.srcObject = stream;
      videoElement.playsInline = true;
      videoElement.muted = true;
      videoElement.autoplay = true;

      await videoElement.play();

      if (mySerial !== this.requestSerial) {
        this.releaseStreamAndVideo();
        return this.getStatus();
      }

      const track = stream.getVideoTracks()[0] ?? null;
      if (track) {
        this.activeTrack = track;
        track.addEventListener("ended", this.handleTrackEnded);
        await this.enforceFixedFraming(track);
      }

      if (mySerial !== this.requestSerial) {
        this.releaseStreamAndVideo();
        return this.getStatus();
      }

      const settings = track?.getSettings();
      const resolvedDeviceId =
        settings?.deviceId || trimmedDeviceId || null;

      this.setStatus({
        active: true,
        connectionState: "connected",
        permissionState: "granted",
        framingMode: "fixed",
        width: videoElement.videoWidth || settings?.width || width,
        height: videoElement.videoHeight || settings?.height || height,
        deviceId: resolvedDeviceId,
        deviceLabel: track?.label || "Default Camera",
        errorMessage: null,
      });

      // Refresh device list now that permission is granted so labels/IDs populate (Safari & Chrome).
      await this.listDevices();
      return this.getStatus();
    } catch (err) {
      if (mySerial !== this.requestSerial) {
        return this.getStatus();
      }
      this.releaseStreamAndVideo();
      return this.setStatus(this.mapStartError(err));
    }
  }

  public async switchDevice(
    deviceId: string | null,
    resolution: ResolutionPreset = this.activeResolution
  ): Promise<CameraStatus> {
    const targetVideo = this.videoElement;
    if (!targetVideo) {
      return this.setStatus({
        ...this.status,
        active: false,
        connectionState: "error",
        errorMessage: "Cannot switch camera without an active video element.",
      });
    }
    return this.start(targetVideo, resolution, deviceId);
  }

  public stop(): void {
    this.requestSerial += 1;
    this.releaseStreamAndVideo();
    this.setStatus({
      active: false,
      connectionState: "idle",
      permissionState: this.status.permissionState,
      framingMode: "fixed",
      width: 0,
      height: 0,
      deviceId: null,
      deviceLabel: null,
      errorMessage: null,
    });
  }

  public dispose(): void {
    this.stop();
    if (
      this.deviceChangeListening &&
      typeof navigator !== "undefined" &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.removeEventListener === "function"
    ) {
      navigator.mediaDevices.removeEventListener(
        "devicechange",
        this.handleDeviceChange
      );
      this.deviceChangeListening = false;
    }
    this.statusListeners.clear();
    this.devicesListeners.clear();
  }

  private async onSystemDevicesChanged(): Promise<void> {
    const updated = await this.listDevices();
    if (
      this.status.active &&
      this.status.deviceId &&
      updated.length > 0 &&
      !updated.some((d) => d.deviceId === this.status.deviceId)
    ) {
      this.handleTrackEnded();
    }
  }

  private ensureDeviceChangeListener(): void {
    if (
      !this.deviceChangeListening &&
      typeof navigator !== "undefined" &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.addEventListener === "function"
    ) {
      navigator.mediaDevices.addEventListener(
        "devicechange",
        this.handleDeviceChange
      );
      this.deviceChangeListening = true;
    }
  }

  private releaseStreamAndVideo(): void {
    if (this.activeTrack) {
      this.activeTrack.removeEventListener("ended", this.handleTrackEnded);
      this.activeTrack = null;
    }
    if (this.stream) {
      this.stopStreamTracks(this.stream);
      this.stream = null;
    }
    if (this.videoElement) {
      this.videoElement.pause();
      this.videoElement.srcObject = null;
      this.videoElement = null;
    }
  }

  private stopStreamTracks(stream: MediaStream): void {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  }

  private async enforceFixedFraming(track: MediaStreamTrack): Promise<void> {
    try {
      const getCaps = (
        track as MediaStreamTrack & {
          getCapabilities?: () => { zoom?: { min?: number; max?: number } };
        }
      ).getCapabilities;
      if (typeof getCaps !== "function" || typeof track.applyConstraints !== "function") {
        return;
      }
      const caps = getCaps.call(track);
      if (
        typeof caps?.zoom?.min !== "number" ||
        typeof caps?.zoom?.max !== "number"
      ) {
        return;
      }
      if (caps.zoom.min > 1 || caps.zoom.max < 1) {
        return;
      }

      await track.applyConstraints({
        advanced: [{ zoom: 1 } as MediaTrackConstraintSet],
      });
    } catch {
      // Some browsers/drivers (e.g. Safari or macOS Continuity/Built-in) ignore or reject zoom constraints.
    }
  }

  private mapStartError(err: unknown): CameraStatus {
    const name = err instanceof DOMException ? err.name : "";
    const rawMessage =
      err instanceof Error ? err.message : "Failed to access camera.";

    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      return {
        active: false,
        connectionState: "error",
        permissionState: "denied",
        framingMode: "fixed",
        width: 0,
        height: 0,
        deviceId: null,
        deviceLabel: null,
        errorMessage:
          "Camera permission denied. Please allow camera access in your browser settings.",
      };
    }

    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      return {
        active: false,
        connectionState: "error",
        permissionState: "unavailable",
        framingMode: "fixed",
        width: 0,
        height: 0,
        deviceId: null,
        deviceLabel: null,
        errorMessage: "No matching camera device found.",
      };
    }

    if (name === "NotReadableError" || name === "TrackStartError") {
      return {
        active: false,
        connectionState: "error",
        permissionState: this.status.permissionState,
        framingMode: "fixed",
        width: 0,
        height: 0,
        deviceId: null,
        deviceLabel: null,
        errorMessage:
          "Camera is currently in use by another application or could not be started.",
      };
    }

    if (name === "OverconstrainedError") {
      return {
        active: false,
        connectionState: "error",
        permissionState: this.status.permissionState,
        framingMode: "fixed",
        width: 0,
        height: 0,
        deviceId: null,
        deviceLabel: null,
        errorMessage:
          "Selected camera or resolution is not supported by this device.",
      };
    }

    return {
      active: false,
      connectionState: "error",
      permissionState: "unavailable",
      framingMode: "fixed",
      width: 0,
      height: 0,
      deviceId: null,
      deviceLabel: null,
      errorMessage: rawMessage,
    };
  }

  private setStatus(next: CameraStatus): CameraStatus {
    this.status = next;
    for (const listener of this.statusListeners) {
      listener(this.getStatus());
    }
    return this.getStatus();
  }

  private emitDevices(): void {
    const snapshot = this.getDevices();
    for (const listener of this.devicesListeners) {
      listener(snapshot);
    }
  }
}
