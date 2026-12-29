import { describe, expect, it } from "vitest";
import { TrackingEngine } from "../../core/TrackingEngine.ts";

function makeTwoSidedRacketFrame(
  width: number,
  height: number,
  rect: { x: number; y: number; w: number; h: number } | null,
  side: "red" | "black" | "solid-black-distractor"
): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const bg = 55 + ((x + y) % 5);
      data[i] = bg;
      data[i + 1] = bg + 2;
      data[i + 2] = bg + 5;
      data[i + 3] = 255;
    }
  }

  if (rect) {
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      for (let x = rect.x; x < rect.x + rect.w; x++) {
        if (x < 0 || x >= width || y < 0 || y >= height) continue;
        const i = (y * width + x) * 4;
        const stripe = ((x - rect.x) + (y - rect.y)) % 8 < 4;

        if (side === "red") {
          data[i] = stripe ? 225 : 240;
          data[i + 1] = stripe ? 32 : 210;
          data[i + 2] = stripe ? 32 : 210;
        } else if (side === "black") {
          // Textured black rubber side (dark charcoal with white edge/logo stripe)
          data[i] = stripe ? 18 : 195;
          data[i + 1] = stripe ? 18 : 195;
          data[i + 2] = stripe ? 22 : 200;
        } else {
          // Solid uniform black distractor (no texture)
          data[i] = 16;
          data[i + 1] = 16;
          data[i + 2] = 18;
        }
        data[i + 3] = 255;
      }
    }
  }

  return { data, width, height, colorSpace: "srgb" } as ImageData;
}

describe("Multi-View Identity Profile Pipeline", () => {
  it("enrolls red View 1 and black View 2 under one objectId, tracks across flips, and re-IDs on View 2", () => {
    const W = 160;
    const H = 120;
    const engine = new TrackingEngine({
      processingWidth: W,
      processingHeight: H,
      samplingDurationMs: 1000,
      enableEmbeddingModel: false,
      multiViewEnrollment: true,
      objectLabel: "Table Tennis Racket",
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
    // Empty background calibration
    for (let k = 0; k < 4; k++) {
      engine.processFrame(makeTwoSidedRacketFrame(W, H, null, "red"), t, fid++);
      t += 100;
    }

    // Stage 1: Red front side in target zone -> WAITING_FOR_SECOND_VIEW
    for (let k = 0; k < 16; k++) {
      engine.processFrame(makeTwoSidedRacketFrame(W, H, objInZone, "red"), t, fid++);
      t += 100;
      if (engine.getTelemetry().enrollment.phase === "WAITING_FOR_SECOND_VIEW") {
        break;
      }
    }
    expect(engine.getTelemetry().enrollment.phase).toBe("WAITING_FOR_SECOND_VIEW");

    // Stage 2: Turn racket to black back side inside target zone -> locks 2-view profile
    let locked = false;
    for (let k = 0; k < 18; k++) {
      const st = engine.processFrame(
        makeTwoSidedRacketFrame(W, H, objInZone, "black"),
        t,
        fid++
      );
      t += 100;
      if (st.status === "tracking") {
        locked = true;
        break;
      }
    }
    expect(locked).toBe(true);

    const profile = engine.getActiveProfile()!;
    expect(profile.views.length).toBe(2);
    const enrolledObjectId = profile.objectId;

    // Flip back to red side while tracking outside target zone -> same objectId, view switches
    const movedPos = { x: 24, y: 50, w: objInZone.w, h: objInZone.h };
    let flipState = engine.getState();
    for (let k = 0; k < 4; k++) {
      flipState = engine.processFrame(
        makeTwoSidedRacketFrame(W, H, movedPos, "red"),
        t,
        fid++
      );
      t += 50;
    }
    expect(flipState.status).toBe("tracking");
    expect(flipState.objectId).toBe(enrolledObjectId);

    // Lose object completely
    for (let k = 0; k < 3; k++) {
      engine.processFrame(makeTwoSidedRacketFrame(W, H, null, "red"), t, fid++);
      t += 50;
    }
    expect(engine.getState().status).toBe("lost");

    // Re-enter showing BLACK side at a new position -> Re-ID locks with same objectId
    const reEntryBlack = { x: 18, y: 18, w: objInZone.w, h: objInZone.h };
    let reIdState = engine.getState();
    for (let k = 0; k < 4; k++) {
      reIdState = engine.processFrame(
        makeTwoSidedRacketFrame(W, H, reEntryBlack, "black"),
        t,
        fid++
      );
      t += 50;
      if (reIdState.status === "tracking") break;
    }
    expect(reIdState.status).toBe("tracking");
    expect(reIdState.objectId).toBe(enrolledObjectId);
    expect(reIdState.isReacquired).toBe(true);
  });

  it("rejects merging View 2 if continuity is broken (object removed for > 1800ms)", () => {
    const W = 160;
    const H = 120;
    const engine = new TrackingEngine({
      processingWidth: W,
      processingHeight: H,
      samplingDurationMs: 1000,
      enableEmbeddingModel: false,
      multiViewEnrollment: true,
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
      engine.processFrame(makeTwoSidedRacketFrame(W, H, null, "red"), t, fid++);
      t += 100;
    }
    for (let k = 0; k < 16; k++) {
      engine.processFrame(makeTwoSidedRacketFrame(W, H, objInZone, "red"), t, fid++);
      t += 100;
      if (engine.getTelemetry().enrollment.phase === "WAITING_FOR_SECOND_VIEW") break;
    }
    expect(engine.getTelemetry().enrollment.phase).toBe("WAITING_FOR_SECOND_VIEW");

    // Object removed for 2100ms (> MAX_CONTINUITY_GAP_MS) -> resets back to WAITING_FOR_OBJECT
    t += 2100;
    engine.processFrame(makeTwoSidedRacketFrame(W, H, null, "black"), t, fid++);
    expect(engine.getTelemetry().enrollment.phase).toBe("WAITING_FOR_OBJECT");
    expect(engine.getTelemetry().enrollment.retryGuidance).toContain("Continuity lost");
  });
});
