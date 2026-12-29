import { describe, expect, it, vi } from "vitest";
import { CameraManager } from "../../camera/CameraManager.ts";
import { TrackingEngine } from "../../core/TrackingEngine.ts";

function makeSyntheticFrame(
  width: number,
  height: number,
  objectRect: { x: number; y: number; w: number; h: number } | null,
  distractorRect: { x: number; y: number; w: number; h: number } | null = null
): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);

  // Neutral textured dark-gray background
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const bg = 38 + ((x + y) % 5);
      data[i] = bg;
      data[i + 1] = bg + 2;
      data[i + 2] = bg + 6;
      data[i + 3] = 255;
    }
  }

  // Draw textured red-and-white striped racket-like object
  if (objectRect) {
    for (let y = objectRect.y; y < objectRect.y + objectRect.h; y++) {
      for (let x = objectRect.x; x < objectRect.x + objectRect.w; x++) {
        if (x < 0 || x >= width || y < 0 || y >= height) continue;
        const i = (y * width + x) * 4;
        const stripe = ((x - objectRect.x) + (y - objectRect.y)) % 8 < 4;
        data[i] = stripe ? 225 : 240;
        data[i + 1] = stripe ? 32 : 210;
        data[i + 2] = stripe ? 32 : 210;
        data[i + 3] = 255;
      }
    }
  }

  // Draw solid-color distractor (same hue, no stripe texture)
  if (distractorRect) {
    for (let y = distractorRect.y; y < distractorRect.y + distractorRect.h; y++) {
      for (let x = distractorRect.x; x < distractorRect.x + distractorRect.w; x++) {
        if (x < 0 || x >= width || y < 0 || y >= height) continue;
        const i = (y * width + x) * 4;
        data[i] = 210;
        data[i + 1] = 35;
        data[i + 2] = 35;
        data[i + 3] = 255;
      }
    }
  }

  return { data, width, height, colorSpace: "srgb" } as ImageData;
}

describe("Synthetic End-to-End Tracking Pipeline", () => {
  it("auto-enrolls in upper-right target zone, tracks outside zone, handles lost & full-frame re-ID", () => {
    const W = 160;
    const H = 120;
    const engine = new TrackingEngine({
      processingWidth: W,
      processingHeight: H,
      samplingDurationMs: 1000,
      enableEmbeddingModel: false,
      objectLabel: "Red Racket",
    });

    const tz = engine.getConfig().enrollmentZone;
    const objInZone = {
      x: Math.round((tz.x + 0.04) * W),
      y: Math.round((tz.y + 0.04) * H),
      w: Math.round(tz.width * 0.65 * W),
      h: Math.round(tz.height * 0.65 * H),
    };

    // 1. Empty background frames -> must NOT lock
    let t = 0;
    let fid = 1;
    for (let k = 0; k < 4; k++) {
      const st = engine.processFrame(makeSyntheticFrame(W, H, null), t, fid++);
      expect(st.status).toBe("searching");
      expect(st.detected).toBe(false);
      t += 100;
    }

    // 2. Object enters upper-right target zone for > 1000ms -> locks automatically
    let locked = false;
    for (let k = 0; k < 16; k++) {
      const st = engine.processFrame(makeSyntheticFrame(W, H, objInZone), t, fid++);
      t += 100;
      if (st.status === "tracking") {
        locked = true;
        break;
      }
    }
    expect(locked).toBe(true);
    expect(engine.getTelemetry().enrollment.phase).toBe("TRACKING");

    // 3. Object moves OUTSIDE the enrollment zone (to bottom-left) -> continues tracking
    let moved = { ...objInZone };
    for (let k = 0; k < 5; k++) {
      moved = { ...moved, x: Math.max(8, moved.x - 14), y: Math.min(H - moved.h - 8, moved.y + 10) };
      const st = engine.processFrame(makeSyntheticFrame(W, H, moved), t, fid++);
      t += 50;
      expect(st.status).toBe("tracking");
      expect(st.detected).toBe(true);
    }

    // 4. Object leaves frame -> enters LOST
    let lostState = engine.getState();
    for (let k = 0; k < 3; k++) {
      lostState = engine.processFrame(makeSyntheticFrame(W, H, null), t, fid++);
      t += 50;
    }
    expect(lostState.status).toBe("lost");
    expect(lostState.detected).toBe(false);

    // 5. Object re-enters at a completely different position -> Re-ID locks it again with same objectId
    const enrolledId = engine.getState().objectId;
    const reEntry = { x: 16, y: 18, w: objInZone.w, h: objInZone.h };
    let reLockedState = engine.getState();
    for (let k = 0; k < 4; k++) {
      reLockedState = engine.processFrame(makeSyntheticFrame(W, H, reEntry), t, fid++);
      t += 50;
      if (reLockedState.status === "tracking") break;
    }
    expect(reLockedState.status).toBe("tracking");
    expect(reLockedState.isReacquired).toBe(true);
    expect(reLockedState.reIdMs).not.toBeNull();
    expect(reLockedState.objectId).toBe(enrolledId);
  });

  it("rejects same-color solid distractor during Re-ID instead of switching identity", () => {
    const W = 160;
    const H = 120;
    const engine = new TrackingEngine({
      processingWidth: W,
      processingHeight: H,
      samplingDurationMs: 1000,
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
      engine.processFrame(makeSyntheticFrame(W, H, null), t, fid++);
      t += 100;
    }
    for (let k = 0; k < 16; k++) {
      const st = engine.processFrame(makeSyntheticFrame(W, H, objInZone), t, fid++);
      t += 100;
      if (st.status === "tracking") break;
    }
    expect(engine.getState().status).toBe("tracking");

    // Enrolled object leaves frame, while a solid red distractor sits in the frame
    const distractor = { x: 20, y: 20, w: objInZone.w, h: objInZone.h };
    let stateAfterDistractor = engine.getState();
    for (let k = 0; k < 6; k++) {
      stateAfterDistractor = engine.processFrame(
        makeSyntheticFrame(W, H, null, distractor),
        t,
        fid++
      );
      t += 80;
    }
    // Must remain lost/reacquiring, NEVER lock onto the distractor
    expect(stateAfterDistractor.status).not.toBe("tracking");
    expect(stateAfterDistractor.detected).toBe(false);
  });

  it("marks simulation mode explicitly and cleans up camera tracks on stop", () => {
    const engine = new TrackingEngine({ enableEmbeddingModel: false });
    const simState = engine.stepSimulation(0.3, 0.7, true, 100);
    expect(simState.detected).toBe(true);
    expect(engine.getTelemetry().isSimulated).toBe(true);
    expect(simState.trackingMethod).toBe("simulation-pointer");

    const stopSpy = vi.fn();
    const cm = new CameraManager() as unknown as {
      stream: { getTracks: () => Array<{ stop: () => void }> } | null;
      stop: () => void;
    };
    cm.stream = { getTracks: () => [{ stop: stopSpy }] };
    cm.stop();
    expect(stopSpy).toHaveBeenCalledOnce();
  });
});
