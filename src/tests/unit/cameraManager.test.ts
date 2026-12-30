import { afterEach, describe, expect, it, vi } from "vitest";
import { CameraManager } from "../../camera/CameraManager.ts";
import { FrameProvider } from "../../camera/FrameProvider.ts";
import { TrackingEngine } from "../../core/TrackingEngine.ts";

type TrackEndedHandler = () => void;

interface MockTrack {
  label: string;
  stop: ReturnType<typeof vi.fn>;
  getSettings: () => { deviceId?: string; width?: number; height?: number };
  addEventListener: (event: string, cb: TrackEndedHandler) => void;
  removeEventListener: (event: string, cb: TrackEndedHandler) => void;
  triggerEnded: () => void;
}

function createMockTrack(
  deviceId: string,
  label: string,
  width = 640,
  height = 480
): MockTrack {
  const listeners = new Set<TrackEndedHandler>();
  return {
    label,
    stop: vi.fn(),
    getSettings: () => ({ deviceId, width, height }),
    addEventListener: (event: string, cb: TrackEndedHandler) => {
      if (event === "ended") listeners.add(cb);
    },
    removeEventListener: (event: string, cb: TrackEndedHandler) => {
      if (event === "ended") listeners.delete(cb);
    },
    triggerEnded: () => {
      for (const cb of [...listeners]) cb();
    },
  };
}

function createMockVideoElement(): HTMLVideoElement {
  return {
    srcObject: null,
    playsInline: false,
    muted: false,
    autoplay: false,
    videoWidth: 640,
    videoHeight: 480,
    play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
  } as unknown as HTMLVideoElement;
}

function setupMockMediaDevices(options: {
  devices?: Array<Partial<MediaDeviceInfo>>;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
}) {
  const listeners = new Map<string, Set<EventListener>>();
  const devices = options.devices ?? [];

  const mockMediaDevices = {
    enumerateDevices: vi.fn().mockResolvedValue(devices),
    getUserMedia:
      options.getUserMedia ??
      vi.fn().mockRejectedValue(new DOMException("Not implemented", "NotFoundError")),
    addEventListener: vi.fn((event: string, cb: EventListener) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(cb);
    }),
    removeEventListener: vi.fn((event: string, cb: EventListener) => {
      listeners.get(event)?.delete(cb);
    }),
    dispatchDeviceChange: () => {
      const evt = new Event("devicechange");
      for (const cb of listeners.get("devicechange") ?? []) {
        cb(evt);
      }
    },
  };

  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: mockMediaDevices,
  });

  return mockMediaDevices;
}

describe("CameraManager (Phase 1)", () => {
  const managers: CameraManager[] = [];

  afterEach(() => {
    while (managers.length > 0) {
      managers.pop()?.dispose();
    }
    vi.restoreAllMocks();
  });

  it("lists only videoinput devices with fallback labels", async () => {
    setupMockMediaDevices({
      devices: [
        { kind: "audioinput", deviceId: "mic-1", label: "Mic", groupId: "g0" },
        { kind: "videoinput", deviceId: "cam-builtin", label: "FaceTime HD Camera", groupId: "g1" },
        { kind: "videoinput", deviceId: "cam-usb", label: "", groupId: "g2" },
      ],
    });

    const cm = new CameraManager();
    managers.push(cm);
    const list = await cm.listDevices();

    expect(list).toEqual([
      { deviceId: "cam-builtin", label: "FaceTime HD Camera", groupId: "g1" },
      { deviceId: "cam-usb", label: "Camera 2", groupId: "g2" },
    ]);
  });

  it("starts with deviceId, switches cameras while stopping previous stream, and prevents duplicate streams", async () => {
    const track1 = createMockTrack("cam-builtin", "FaceTime HD Camera");
    const track2 = createMockTrack("cam-usb", "USB Webcam", 1280, 720);

    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce({ getTracks: () => [track1], getVideoTracks: () => [track1] })
      .mockResolvedValueOnce({ getTracks: () => [track2], getVideoTracks: () => [track2] });

    setupMockMediaDevices({
      devices: [
        { kind: "videoinput", deviceId: "cam-builtin", label: "FaceTime HD Camera", groupId: "g1" },
        { kind: "videoinput", deviceId: "cam-usb", label: "USB Webcam", groupId: "g2" },
      ],
      getUserMedia,
    });

    const cm = new CameraManager();
    managers.push(cm);
    const video = createMockVideoElement();

    const s1 = await cm.start(video, "640x480", "cam-builtin");
    expect(s1.active).toBe(true);
    expect(s1.connectionState).toBe("connected");
    expect(s1.deviceId).toBe("cam-builtin");
    expect(getUserMedia).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        audio: false,
        video: expect.objectContaining({ deviceId: { exact: "cam-builtin" } }),
      })
    );

    const s2 = await cm.switchDevice("cam-usb", "1280x720");
    expect(track1.stop).toHaveBeenCalledOnce();
    expect(s2.active).toBe(true);
    expect(s2.deviceId).toBe("cam-usb");
    expect(s2.deviceLabel).toBe("USB Webcam");
    expect(track2.stop).not.toHaveBeenCalled();

    cm.stop();
    expect(track2.stop).toHaveBeenCalledOnce();
    expect(video.srcObject).toBeNull();
  });

  it("discards stale getUserMedia stream if stop() is called while pending", async () => {
    const staleTrack = createMockTrack("cam-1", "Built-in");
    let resolveStream!: (value: unknown) => void;
    const pendingPromise = new Promise((resolve) => {
      resolveStream = resolve;
    });

    setupMockMediaDevices({
      getUserMedia: vi.fn().mockReturnValue(pendingPromise),
    });

    const cm = new CameraManager();
    managers.push(cm);
    const video = createMockVideoElement();

    const startPromise = cm.start(video, "640x480", "cam-1");
    cm.stop();

    resolveStream({ getTracks: () => [staleTrack], getVideoTracks: () => [staleTrack] });
    const status = await startPromise;

    expect(staleTrack.stop).toHaveBeenCalledOnce();
    expect(status.active).toBe(false);
    expect(status.connectionState).toBe("idle");
  });

  it("handles permission denial cleanly", async () => {
    setupMockMediaDevices({
      getUserMedia: vi
        .fn()
        .mockRejectedValue(new DOMException("Permission denied", "NotAllowedError")),
    });

    const cm = new CameraManager();
    managers.push(cm);
    const video = createMockVideoElement();

    const status = await cm.start(video);
    expect(status.active).toBe(false);
    expect(status.permissionState).toBe("denied");
    expect(status.connectionState).toBe("error");
    expect(status.errorMessage).toContain("permission denied");
  });

  it("detects disconnect via track.ended and cleans up resources", async () => {
    const track = createMockTrack("cam-usb", "USB Webcam");
    setupMockMediaDevices({
      devices: [
        { kind: "videoinput", deviceId: "cam-usb", label: "USB Webcam", groupId: "g2" },
      ],
      getUserMedia: vi
        .fn()
        .mockResolvedValue({ getTracks: () => [track], getVideoTracks: () => [track] }),
    });

    const cm = new CameraManager();
    managers.push(cm);
    const video = createMockVideoElement();
    const statuses: string[] = [];
    cm.subscribeStatus((s) => statuses.push(s.connectionState));

    await cm.start(video, "640x480", "cam-usb");
    track.triggerEnded();

    expect(cm.getStatus().active).toBe(false);
    expect(cm.getStatus().connectionState).toBe("disconnected");
    expect(video.srcObject).toBeNull();
    expect(statuses).toContain("disconnected");
  });

  it("refreshes devices on devicechange and removes listener on dispose", async () => {
    const devicesList: Array<Partial<MediaDeviceInfo>> = [
      { kind: "videoinput", deviceId: "cam-1", label: "Built-in", groupId: "g1" },
    ];
    const mockMd = setupMockMediaDevices({ devices: devicesList });

    const cm = new CameraManager();
    managers.push(cm);
    const snapshots: number[] = [];
    cm.subscribeDevices((d) => snapshots.push(d.length));

    devicesList.push({
      kind: "videoinput",
      deviceId: "cam-usb",
      label: "USB Cam",
      groupId: "g2",
    });
    mockMd.dispatchDeviceChange();

    await vi.waitFor(() => {
      expect(cm.getDevices()).toHaveLength(2);
    });

    cm.dispose();
    expect(mockMd.removeEventListener).toHaveBeenCalledWith(
      "devicechange",
      expect.any(Function)
    );
  });

  it("stops every track of a multi-track stream on switch and rejects stale getUserMedia races", async () => {
    const t1a = createMockTrack("cam-1", "Cam 1 A");
    const t1b = createMockTrack("cam-1", "Cam 1 B");
    const t2 = createMockTrack("cam-2", "Cam 2");

    let resolveCam1!: (value: unknown) => void;
    let resolveCam2!: (value: unknown) => void;

    const getUserMedia = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveCam1 = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveCam2 = resolve;
          })
      );

    setupMockMediaDevices({
      devices: [
        { kind: "videoinput", deviceId: "cam-1", label: "Cam 1", groupId: "g1" },
        { kind: "videoinput", deviceId: "cam-2", label: "Cam 2", groupId: "g2" },
      ],
      getUserMedia,
    });

    const cm = new CameraManager();
    managers.push(cm);
    const video = createMockVideoElement();

    // Concurrent starts: cam-1 starts, then cam-2 immediately supersedes it
    const p1 = cm.start(video, "640x480", "cam-1");
    const p2 = cm.start(video, "640x480", "cam-2");

    // Resolve cam-2 first, then stale cam-1 resolves later
    resolveCam2({ getTracks: () => [t2], getVideoTracks: () => [t2] });
    const s2 = await p2;

    resolveCam1({ getTracks: () => [t1a, t1b], getVideoTracks: () => [t1a] });
    await p1;

    expect(t1a.stop).toHaveBeenCalledOnce();
    expect(t1b.stop).toHaveBeenCalledOnce();
    expect(t2.stop).not.toHaveBeenCalled();
    expect(s2.deviceId).toBe("cam-2");
    expect(cm.getStatus().deviceId).toBe("cam-2");
    expect(cm.getStatus().active).toBe(true);
  });

  it("stops frame processing on disconnect and cleans up all tracks/listeners on engine dispose", async () => {
    const track1 = createMockTrack("cam-builtin", "FaceTime HD");
    const track2 = createMockTrack("cam-usb", "USB Cam");
    const mockMd = setupMockMediaDevices({
      devices: [
        { kind: "videoinput", deviceId: "cam-builtin", label: "FaceTime HD", groupId: "g1" },
        { kind: "videoinput", deviceId: "cam-usb", label: "USB Cam", groupId: "g2" },
      ],
      getUserMedia: vi
        .fn()
        .mockResolvedValueOnce({ getTracks: () => [track1], getVideoTracks: () => [track1] })
        .mockResolvedValueOnce({ getTracks: () => [track2], getVideoTracks: () => [track2] }),
    });

    const engine = new TrackingEngine({ enableEmbeddingModel: false });
    const video = createMockVideoElement();
    const stopLoopSpy = vi.spyOn(
      (engine as unknown as { frameProvider: FrameProvider }).frameProvider,
      "stopLoop"
    );

    await engine.startCamera(video, "cam-builtin");
    track1.triggerEnded();

    expect(stopLoopSpy).toHaveBeenCalled();
    expect(engine.getCameraStatus().connectionState).toBe("disconnected");

    // Reconnect / switch to USB camera after disconnect
    const status2 = await engine.switchCamera("cam-usb");
    expect(status2.active).toBe(true);
    expect(status2.deviceId).toBe("cam-usb");

    // Disposing engine stops active tracks and removes devicechange listener
    engine.dispose();
    expect(track2.stop).toHaveBeenCalledOnce();
    expect(mockMd.removeEventListener).toHaveBeenCalledWith(
      "devicechange",
      expect.any(Function)
    );
  });

  it("does not create duplicate frame loops on repeated start/stop or self-stopping onFrame", () => {
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextId++;
      rafCallbacks.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      rafCallbacks.delete(id);
    });

    const fp = new FrameProvider(320, 240);
    const fakeVideo = {
      readyState: 2,
      videoWidth: 320,
      videoHeight: 240,
    } as unknown as HTMLVideoElement;
    vi.spyOn(fp, "captureMirroredFrame").mockReturnValue({
      imageData: { data: new Uint8ClampedArray(4), width: 1, height: 1 } as ImageData,
      width: 1,
      height: 1,
      timestamp: 100,
      frameId: 1,
      mirrored: true,
    });

    const onFrame = vi.fn(() => {
      fp.stopLoop(fakeVideo);
    });

    // Repeated start/stop should never leave > 1 pending rAF
    fp.startLoop(fakeVideo, onFrame);
    fp.startLoop(fakeVideo, onFrame);
    expect(rafCallbacks.size).toBe(1);

    // Firing the callback when onFrame calls stopLoop() must NOT schedule another rAF
    const firstEntry = [...rafCallbacks.entries()][0];
    expect(firstEntry).toBeDefined();
    rafCallbacks.clear();
    firstEntry![1](16);
    expect(onFrame).toHaveBeenCalledOnce();
    expect(rafCallbacks.size).toBe(0);

    vi.unstubAllGlobals();
  });

  it("Check A: engine.dispose() is idempotent across consecutive pagehide/beforeunload calls", async () => {
    const track = createMockTrack("cam-1", "Built-in");
    const mockMd = setupMockMediaDevices({
      devices: [{ kind: "videoinput", deviceId: "cam-1", label: "Built-in", groupId: "g1" }],
      getUserMedia: vi
        .fn()
        .mockResolvedValue({ getTracks: () => [track], getVideoTracks: () => [track] }),
    });

    const engine = new TrackingEngine({ enableEmbeddingModel: false });
    const video = createMockVideoElement();
    await engine.startCamera(video, "cam-1");

    expect(() => {
      engine.dispose();
      engine.dispose();
    }).not.toThrow();

    expect(track.stop).toHaveBeenCalledOnce();
    expect(mockMd.removeEventListener).toHaveBeenCalledWith(
      "devicechange",
      expect.any(Function)
    );
  });

  it("Check B: 4-step rapid camera switching (builtin -> usb -> builtin -> usb) keeps only the final USB stream active", async () => {
    const tBuiltin1 = createMockTrack("cam-builtin", "Built-in 1");
    const tUsb1 = createMockTrack("cam-usb", "USB 1");
    const tBuiltin2 = createMockTrack("cam-builtin", "Built-in 2");
    const tUsbFinal = createMockTrack("cam-usb", "USB Final");

    let resUsb1!: (v: unknown) => void;
    let resBuiltin2!: (v: unknown) => void;
    let resUsbFinal!: (v: unknown) => void;

    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce({ getTracks: () => [tBuiltin1], getVideoTracks: () => [tBuiltin1] })
      .mockImplementationOnce(() => new Promise((r) => { resUsb1 = r; }))
      .mockImplementationOnce(() => new Promise((r) => { resBuiltin2 = r; }))
      .mockImplementationOnce(() => new Promise((r) => { resUsbFinal = r; }));

    setupMockMediaDevices({
      devices: [
        { kind: "videoinput", deviceId: "cam-builtin", label: "Built-in", groupId: "g1" },
        { kind: "videoinput", deviceId: "cam-usb", label: "USB Cam", groupId: "g2" },
      ],
      getUserMedia,
    });

    const engine = new TrackingEngine({ enableEmbeddingModel: false });
    const video = createMockVideoElement();

    // 1. Start built-in
    await engine.startCamera(video, "cam-builtin");

    // 2. Switch to USB (pending)
    const pUsb1 = engine.switchCamera("cam-usb");
    // 3. Before transition completes, switch back to built-in (pending)
    const pBuiltin2 = engine.switchCamera("cam-builtin");
    // 4. Finally switch to USB
    const pUsbFinal = engine.switchCamera("cam-usb");

    // Out-of-order resolution: final USB resolves, then stale ones resolve later
    resUsbFinal({ getTracks: () => [tUsbFinal], getVideoTracks: () => [tUsbFinal] });
    const finalStatus = await pUsbFinal;

    resBuiltin2({ getTracks: () => [tBuiltin2], getVideoTracks: () => [tBuiltin2] });
    resUsb1({ getTracks: () => [tUsb1], getVideoTracks: () => [tUsb1] });
    await Promise.all([pUsb1, pBuiltin2]);

    expect(tBuiltin1.stop).toHaveBeenCalledOnce();
    expect(tUsb1.stop).toHaveBeenCalledOnce();
    expect(tBuiltin2.stop).toHaveBeenCalledOnce();
    expect(tUsbFinal.stop).not.toHaveBeenCalled();
    expect(finalStatus.active).toBe(true);
    expect(finalStatus.deviceId).toBe("cam-usb");
    expect(engine.getCameraStatus().deviceId).toBe("cam-usb");

    engine.dispose();
    expect(tUsbFinal.stop).toHaveBeenCalledOnce();
  });

  it("Check C: reconnects USB camera after physical disconnect without recreating TrackingEngine", async () => {
    const tUsb1 = createMockTrack("cam-usb", "USB Cam");
    const tUsb2 = createMockTrack("cam-usb", "USB Cam");
    const devicesList: Array<Partial<MediaDeviceInfo>> = [
      { kind: "videoinput", deviceId: "cam-builtin", label: "Built-in", groupId: "g1" },
      { kind: "videoinput", deviceId: "cam-usb", label: "USB Cam", groupId: "g2" },
    ];

    const mockMd = setupMockMediaDevices({
      devices: devicesList,
      getUserMedia: vi
        .fn()
        .mockResolvedValueOnce({ getTracks: () => [tUsb1], getVideoTracks: () => [tUsb1] })
        .mockResolvedValueOnce({ getTracks: () => [tUsb2], getVideoTracks: () => [tUsb2] }),
    });

    const engine = new TrackingEngine({ enableEmbeddingModel: false });
    const video = createMockVideoElement();

    await engine.startCamera(video, "cam-usb");

    // Simulate physical USB unplug: track ends + device disappears
    devicesList.pop();
    tUsb1.triggerEnded();
    mockMd.dispatchDeviceChange();

    expect(engine.getCameraStatus().connectionState).toBe("disconnected");
    expect(engine.getCameraStatus().active).toBe(false);

    // Simulate plugging USB camera back in
    devicesList.push({ kind: "videoinput", deviceId: "cam-usb", label: "USB Cam", groupId: "g2" });
    mockMd.dispatchDeviceChange();
    await vi.waitFor(() => {
      expect(engine.getCameraStatus().connectionState).toBe("disconnected");
    });

    // Reconnect on the same TrackingEngine instance
    const reconnected = await engine.switchCamera("cam-usb");
    expect(reconnected.active).toBe(true);
    expect(reconnected.connectionState).toBe("connected");
    expect(reconnected.deviceId).toBe("cam-usb");

    engine.dispose();
  });

  it("Fixed framing 1 & 2: disables zoom when supported and never requests auto-framing/pan/tilt", async () => {
    const applyConstraints = vi.fn().mockResolvedValue(undefined);
    const track = {
      ...createMockTrack("cam-builtin", "FaceTime HD Camera"),
      getCapabilities: () => ({ zoom: { min: 1, max: 4, step: 0.1 } }),
      applyConstraints,
    };

    const getUserMedia = vi
      .fn()
      .mockResolvedValue({ getTracks: () => [track], getVideoTracks: () => [track] });

    setupMockMediaDevices({
      devices: [
        { kind: "videoinput", deviceId: "cam-builtin", label: "FaceTime HD Camera", groupId: "g1" },
      ],
      getUserMedia,
    });

    const cm = new CameraManager();
    managers.push(cm);
    const video = createMockVideoElement();

    const status = await cm.start(video, "640x480");
    expect(status.active).toBe(true);
    expect(status.framingMode).toBe("fixed");

    const gumCall = getUserMedia.mock.calls[0]?.[0] as MediaStreamConstraints;
    const videoConstraints = gumCall.video as Record<string, unknown>;
    expect(videoConstraints.pan).toBeUndefined();
    expect(videoConstraints.tilt).toBeUndefined();
    expect(videoConstraints.zoom).toBeUndefined();

    expect(applyConstraints).toHaveBeenCalledWith({
      advanced: [{ zoom: 1 }],
    });
  });

  it("Fixed framing 1b: does not force zoom when 1 is outside driver supported range", async () => {
    const applyConstraints = vi.fn().mockResolvedValue(undefined);
    const track = {
      ...createMockTrack("cam-builtin", "FaceTime HD Camera"),
      getCapabilities: () => ({ zoom: { min: 2, max: 5, step: 0.1 } }),
      applyConstraints,
    };

    setupMockMediaDevices({
      devices: [
        { kind: "videoinput", deviceId: "cam-builtin", label: "FaceTime HD Camera", groupId: "g1" },
      ],
      getUserMedia: vi
        .fn()
        .mockResolvedValue({ getTracks: () => [track], getVideoTracks: () => [track] }),
    });

    const cm = new CameraManager();
    managers.push(cm);
    const video = createMockVideoElement();

    const status = await cm.start(video, "640x480");
    expect(status.active).toBe(true);
    expect(applyConstraints).not.toHaveBeenCalled();
  });

  it("Fixed framing 3: FrameProvider transmits full uncropped frame without digital zoom", () => {
    const drawImage = vi.fn();
    const getImageData = vi.fn().mockReturnValue({
      data: new Uint8ClampedArray(320 * 240 * 4),
      width: 320,
      height: 240,
    });
    const fakeCtx = {
      save: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      drawImage,
      restore: vi.fn(),
      getImageData,
    };

    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tagName: string) => {
      if (tagName === "canvas") {
        return {
          width: 320,
          height: 240,
          getContext: () => fakeCtx,
        } as unknown as HTMLCanvasElement;
      }
      return origCreateElement(tagName);
    });

    const fp = new FrameProvider(320, 240);
    const video = {
      readyState: 2,
      videoWidth: 640,
      videoHeight: 480,
    } as unknown as HTMLVideoElement;

    const frame = fp.captureMirroredFrame(video, 123);
    expect(frame).not.toBeNull();
    expect(frame?.width).toBe(320);
    expect(frame?.height).toBe(240);
    // 5-arg drawImage(video, 0, 0, w, h) confirms no source crop/zoom rectangle
    expect(drawImage).toHaveBeenCalledWith(video, 0, 0, 320, 240);
  });

  it("Fixed framing 4 & 5: object movement does not alter camera parameters and stop cleans up all resources", async () => {
    const applyConstraints = vi.fn().mockResolvedValue(undefined);
    const track = {
      ...createMockTrack("cam-builtin", "FaceTime HD Camera"),
      getCapabilities: () => ({ zoom: { min: 1, max: 3 } }),
      applyConstraints,
    };
    const mockMd = setupMockMediaDevices({
      devices: [
        { kind: "videoinput", deviceId: "cam-builtin", label: "FaceTime HD Camera", groupId: "g1" },
      ],
      getUserMedia: vi
        .fn()
        .mockResolvedValue({ getTracks: () => [track], getVideoTracks: () => [track] }),
    });

    const engine = new TrackingEngine({ enableEmbeddingModel: false });
    const video = createMockVideoElement();
    await engine.startCamera(video);

    expect(mockMd.getUserMedia).toHaveBeenCalledTimes(1);
    expect(applyConstraints).toHaveBeenCalledTimes(1);

    // Move object across frame — camera constraints and resolution must remain unchanged
    engine.stepSimulation(0.1, 0.2, true, 100);
    engine.stepSimulation(0.9, 0.8, true, 133);
    expect(mockMd.getUserMedia).toHaveBeenCalledTimes(1);
    expect(applyConstraints).toHaveBeenCalledTimes(1);
    expect(engine.getTelemetry().frameResolution).toEqual({ width: 320, height: 240 });

    engine.stopCamera();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(video.srcObject).toBeNull();
    expect(engine.getCameraStatus().active).toBe(false);
    engine.dispose();
  });
});
