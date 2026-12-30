import { describe, expect, it, vi } from "vitest";
import { TrackingEngine } from "../../core/TrackingEngine.ts";

function makeTexturedObjectFrame(
  width: number,
  height: number,
  rect: { x: number; y: number; w: number; h: number } | null,
  variant: "target" | "target-rotated" | "distractor-solid" | "distractor-other-color" = "target"
): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      data[idx] = 225;
      data[idx + 1] = 230;
      data[idx + 2] = 235;
      data[idx + 3] = 255;
    }
  }

  if (rect) {
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      for (let x = rect.x; x < rect.x + rect.w; x++) {
        if (x < 0 || x >= width || y < 0 || y >= height) continue;
        const idx = (y * width + x) * 4;
        const lx = x - rect.x;
        const ly = y - rect.y;

        if (variant === "distractor-solid") {
          // Solid red circle/oval distractor (same color, different geometry & no inner texture)
          const cx = rect.w / 2;
          const cy = rect.h / 2;
          const normR = Math.hypot((lx - cx) / (rect.w / 2), (ly - cy) / (rect.h / 2));
          if (normR <= 0.9) {
            data[idx] = 220;
            data[idx + 1] = 35;
            data[idx + 2] = 35;
          }
        } else if (variant === "distractor-other-color") {
          data[idx] = 30;
          data[idx + 1] = 170;
          data[idx + 2] = 60;
        } else if (variant === "target-rotated") {
          // Dark side / rotated view
          const stripe = (lx - ly + 40) % 12 < 6;
          data[idx] = stripe ? 35 : 80;
          data[idx + 1] = stripe ? 35 : 85;
          data[idx + 2] = stripe ? 42 : 95;
        } else {
          // High-contrast textured red target
          const inInner =
            lx > rect.w * 0.25 &&
            lx < rect.w * 0.75 &&
            ly > rect.h * 0.2 &&
            ly < rect.h * 0.8;
          const stripe = (lx + ly) % 10 < 5;
          data[idx] = inInner ? 245 : stripe ? 215 : 165;
          data[idx + 1] = inInner ? 225 : stripe ? 35 : 25;
          data[idx + 2] = inInner ? 45 : stripe ? 35 : 25;
        }
      }
    }
  }

  return { data, width, height, colorSpace: "srgb" } as ImageData;
}

function enrollObject(engine: TrackingEngine, W: number, H: number) {
  const tz = engine.getConfig().enrollmentZone;
  const objInZone = {
    x: Math.round((tz.x + 0.04) * W),
    y: Math.round((tz.y + 0.04) * H),
    w: Math.round(tz.width * 0.65 * W),
    h: Math.round(tz.height * 0.65 * H),
  };

  let t = 0;
  let fid = 1;
  for (let k = 0; k < 4; k++) {
    engine.processFrame(makeTexturedObjectFrame(W, H, null), t, fid++);
    t += 100;
  }

  let lockedState = engine.getState();
  for (let k = 0; k < 18; k++) {
    lockedState = engine.processFrame(
      makeTexturedObjectFrame(W, H, objInZone, "target"),
      t,
      fid++
    );
    t += 100;
    if (lockedState.status === "tracking") break;
  }

  expect(lockedState.status).toBe("tracking");
  expect(lockedState.objectId).toBeTruthy();
  return { objectId: lockedState.objectId!, objInZone, t, fid };
}

describe("Object Reacquisition (Phase 1 Bug Investigation)", () => {
  const W = 160;
  const H = 120;

  it("1. Object disappears and same object returns (even off-grid) -> reacquires same objectId", () => {
    const engine = new TrackingEngine({
      processingWidth: W,
      processingHeight: H,
      samplingDurationMs: 1000,
      enableEmbeddingModel: false,
    });
    const { objectId, objInZone, t: t0, fid: fid0 } = enrollObject(engine, W, H);
    let t = t0;
    let fid = fid0;

    // Leave frame -> becomes lost
    for (let k = 0; k < 4; k++) {
      engine.processFrame(makeTexturedObjectFrame(W, H, null), t, fid++);
      t += 100;
    }
    expect(engine.getState().status).toBe("lost");
    expect(engine.getActiveProfile()?.objectId).toBe(objectId);

    // Same object returns at an off-grid position (shifted away from 8x6 grid centers)
    const offGridPos = { x: 18, y: 54, w: objInZone.w, h: objInZone.h };
    let st = engine.getState();
    for (let k = 0; k < 5; k++) {
      st = engine.processFrame(
        makeTexturedObjectFrame(W, H, offGridPos, "target"),
        t,
        fid++
      );
      t += 100;
      if (st.status === "tracking") break;
    }

    expect(st.status).toBe("tracking");
    expect(st.detected).toBe(true);
    expect(st.objectId).toBe(objectId);
    expect(st.isReacquired).toBe(true);
  });

  it("2. Object disappears and different/distractor object appears -> rejected, remains lost", () => {
    const engine = new TrackingEngine({
      processingWidth: W,
      processingHeight: H,
      samplingDurationMs: 1000,
      enableEmbeddingModel: false,
    });
    const { objectId, objInZone, t: t0, fid: fid0 } = enrollObject(engine, W, H);
    let t = t0;
    let fid = fid0;

    for (let k = 0; k < 4; k++) {
      engine.processFrame(makeTexturedObjectFrame(W, H, null), t, fid++);
      t += 100;
    }
    expect(engine.getState().status).toBe("lost");

    // Solid same-color distractor and other-color distractor must be rejected
    const distBox = { x: 24, y: 48, w: objInZone.w, h: objInZone.h };
    for (let k = 0; k < 5; k++) {
      const st = engine.processFrame(
        makeTexturedObjectFrame(W, H, distBox, "distractor-solid"),
        t,
        fid++
      );
      t += 100;
      expect(st.status).toBe("lost");
      expect(st.detected).toBe(false);
    }
    for (let k = 0; k < 5; k++) {
      const st = engine.processFrame(
        makeTexturedObjectFrame(W, H, distBox, "distractor-other-color"),
        t,
        fid++
      );
      t += 100;
      expect(st.status).toBe("lost");
      expect(st.detected).toBe(false);
    }
    expect(engine.getActiveProfile()?.objectId).toBe(objectId);
  });

  it("3. Object disappears and returns after a long duration (15s) -> profile preserved and reacquired", () => {
    const engine = new TrackingEngine({
      processingWidth: W,
      processingHeight: H,
      samplingDurationMs: 1000,
      enableEmbeddingModel: false,
    });
    const { objectId, objInZone, t: t0, fid: fid0 } = enrollObject(engine, W, H);
    let t = t0;
    let fid = fid0;

    for (let k = 0; k < 4; k++) {
      engine.processFrame(makeTexturedObjectFrame(W, H, null), t, fid++);
      t += 100;
    }
    expect(engine.getState().status).toBe("lost");

    // 15 seconds pass while object is out of frame
    t += 15000;
    engine.processFrame(makeTexturedObjectFrame(W, H, null), t, fid++);
    expect(engine.getState().status).toBe("lost");
    expect(engine.getActiveProfile()?.objectId).toBe(objectId);

    // Returns after 15s
    const returnPos = { x: 40, y: 40, w: objInZone.w, h: objInZone.h };
    let st = engine.getState();
    for (let k = 0; k < 4; k++) {
      st = engine.processFrame(
        makeTexturedObjectFrame(W, H, returnPos, "target"),
        t,
        fid++
      );
      t += 100;
      if (st.status === "tracking") break;
    }
    expect(st.status).toBe("tracking");
    expect(st.objectId).toBe(objectId);
  });

  it("4 & 6. Object disappears and returns from a different enrolled view/angle -> multi-view re-ID preserves objectId", () => {
    const engine = new TrackingEngine({
      processingWidth: W,
      processingHeight: H,
      samplingDurationMs: 700,
      multiViewEnrollment: true,
      enableEmbeddingModel: false,
    });
    const tz = engine.getConfig().enrollmentZone;
    const objInZone = {
      x: Math.round((tz.x + 0.04) * W),
      y: Math.round((tz.y + 0.04) * H),
      w: Math.round(tz.width * 0.65 * W),
      h: Math.round(tz.height * 0.65 * H),
    };

    let t = 0;
    let fid = 1;
    for (let k = 0; k < 4; k++) {
      engine.processFrame(makeTexturedObjectFrame(W, H, null), t, fid++);
      t += 100;
    }
    // View 1
    for (let k = 0; k < 12; k++) {
      engine.processFrame(makeTexturedObjectFrame(W, H, objInZone, "target"), t, fid++);
      t += 100;
      if (engine.getTelemetry().enrollment.phase === "WAITING_FOR_SECOND_VIEW") break;
    }
    // View 2 (rotated/back side)
    let st = engine.getState();
    for (let k = 0; k < 12; k++) {
      st = engine.processFrame(
        makeTexturedObjectFrame(W, H, objInZone, "target-rotated"),
        t,
        fid++
      );
      t += 100;
      if (st.status === "tracking") break;
    }
    expect(st.status).toBe("tracking");
    const objectId = st.objectId!;

    // Lose object
    for (let k = 0; k < 4; k++) {
      engine.processFrame(makeTexturedObjectFrame(W, H, null), t, fid++);
      t += 100;
    }
    expect(engine.getState().status).toBe("lost");

    // Return showing View 2 (different angle)
    const returnPos = { x: 30, y: 45, w: objInZone.w, h: objInZone.h };
    for (let k = 0; k < 5; k++) {
      st = engine.processFrame(
        makeTexturedObjectFrame(W, H, returnPos, "target-rotated"),
        t,
        fid++
      );
      t += 100;
      if (st.status === "tracking") break;
    }
    expect(st.status).toBe("tracking");
    expect(st.objectId).toBe(objectId);
    expect(st.isReacquired).toBe(true);
  });

  it("5. Object disappears and stopCamera() is called before it returns -> cleans up tracks and resets to idle", async () => {
    const trackStop = vi.fn();
    const fakeTrack = {
      label: "Built-in",
      stop: trackStop,
      getSettings: () => ({ deviceId: "cam-1", width: 640, height: 480 }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        enumerateDevices: vi.fn().mockResolvedValue([]),
        getUserMedia: vi
          .fn()
          .mockResolvedValue({ getTracks: () => [fakeTrack], getVideoTracks: () => [fakeTrack] }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    const engine = new TrackingEngine({
      processingWidth: W,
      processingHeight: H,
      samplingDurationMs: 1000,
      enableEmbeddingModel: false,
    });
    const fakeVideo = {
      srcObject: null,
      playsInline: false,
      muted: false,
      autoplay: false,
      readyState: 2,
      videoWidth: 640,
      videoHeight: 480,
      play: vi.fn().mockResolvedValue(undefined),
      pause: vi.fn(),
    } as unknown as HTMLVideoElement;

    await engine.startCamera(fakeVideo);
    const { t: t0, fid: fid0 } = enrollObject(engine, W, H);
    let t = t0;
    let fid = fid0;

    for (let k = 0; k < 4; k++) {
      engine.processFrame(makeTexturedObjectFrame(W, H, null), t, fid++);
      t += 100;
    }
    expect(engine.getState().status).toBe("lost");

    engine.stopCamera();
    expect(trackStop).toHaveBeenCalledOnce();
    expect(engine.getState().status).toBe("idle");
    expect(engine.getActiveProfile()).toBeNull();
    engine.dispose();
  });
});
