import { describe, expect, it } from "vitest";
import { createDefaultConfig } from "../../core/TrackingConfig.ts";
import { TrackingLifecycle } from "../../core/TrackingLifecycle.ts";
import { ColorAnalyzer } from "../../recognition/ColorAnalyzer.ts";
import { EmbeddingExtractor } from "../../recognition/EmbeddingExtractor.ts";
import type { ObjectProfile } from "../../reidentification/ObjectProfile.ts";
import { ProfileManager } from "../../reidentification/ProfileManager.ts";
import { TrackerSelector } from "../../tracking/TrackerSelector.ts";

function makeDummyImageData(w = 64, h = 48): ImageData {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = 200;
    data[i * 4 + 1] = 40;
    data[i * 4 + 2] = 40;
    data[i * 4 + 3] = 255;
  }
  return { data, width: w, height: h, colorSpace: "srgb" } as ImageData;
}

function makeDummyProfile(): ObjectProfile {
  const hist = new Float32Array(148);
  hist[0] = 0.8;
  hist[1] = 0.2;
  return {
    objectId: "obj_1",
    label: "Red Racket",
    createdAt: 0,
    initialBbox: { x: 0.6, y: 0.1, width: 0.2, height: 0.25 },
    views: [],
    activeViewId: null,
    sharedGeometry: {
      aspectRatio: 0.8,
      areaNorm: 0.05,
      edgeDescriptor: new Float32Array(8),
    },
    viewTransitions: 0,
    referenceSamples: [],
    referenceHistogram: new Float32Array(hist),
    referenceEmbedding: null,
    adaptiveHistogram: new Float32Array(hist),
    adaptiveTemplate: new Float32Array(24 * 24),
    adaptiveEdgeHistogram: new Float32Array(8),
    adaptiveEmbedding: null,
    dominantColor: { dominantHue: 0, dominantSaturation: 0.8, dominantValue: 0.78 },
    aspectRatio: 0.8,
    enrollmentConfidence: 0.9,
    onlineUpdateCount: 0,
  };
}

describe("TrackingLifecycle", () => {
  it("enforces valid enrollment and tracking state transitions", () => {
    const lc = new TrackingLifecycle();
    expect(lc.getEnrollmentPhase()).toBe("IDLE");
    expect(lc.transitionEnrollment("TRACKING")).toBe(false);
    expect(lc.transitionEnrollment("CAMERA_READY")).toBe(true);
    expect(lc.transitionEnrollment("WAITING_FOR_OBJECT")).toBe(true);
    expect(lc.transitionEnrollment("OBJECT_CANDIDATE")).toBe(true);
    expect(lc.transitionEnrollment("SAMPLE_COLLECTION")).toBe(true);
    expect(lc.transitionEnrollment("PROFILE_VALIDATION")).toBe(true);
    expect(lc.transitionEnrollment("OBJECT_LOCKED")).toBe(true);
    expect(lc.transitionEnrollment("TRACKING")).toBe(true);

    expect(lc.transitionTracking("searching")).toBe(true);
    expect(lc.transitionTracking("tracking")).toBe(true);
    expect(lc.transitionTracking("lost")).toBe(true);
    expect(lc.transitionTracking("reacquiring")).toBe(true);
    expect(lc.transitionTracking("tracking")).toBe(true);
  });
});

describe("ProfileManager update gating", () => {
  it("blocks profile updates during lost, reacquiring, or low confidence/quality", () => {
    const pm = new ProfileManager();
    const config = createDefaultConfig();
    const profile = makeDummyProfile();
    const img = makeDummyImageData();
    const emb = new EmbeddingExtractor();

    expect(pm.canUpdateProfile("lost", 0.95, 0.95, config).allowed).toBe(false);
    expect(pm.canUpdateProfile("reacquiring", 0.95, 0.95, config).allowed).toBe(false);
    expect(pm.canUpdateProfile("tracking", 0.5, 0.95, config).allowed).toBe(false);
    expect(pm.canUpdateProfile("tracking", 0.95, 0.5, config).allowed).toBe(false);

    const allowed = pm.maybeUpdateProfile(
      profile,
      img,
      { x: 0.2, y: 0.2, width: 0.2, height: 0.2 },
      "tracking",
      0.9,
      0.88,
      1000,
      config,
      emb
    );
    expect(allowed.allowed).toBe(true);
    expect(profile.onlineUpdateCount).toBe(1);
    // Frozen reference histogram remains untouched
    expect(profile.referenceHistogram[0]).toBeCloseTo(0.8, 5);
  });
});

describe("TrackerSelector", () => {
  it("returns distinct algorithmic configurations per comparison mode", () => {
    const fast = TrackerSelector.select("fast");
    const hybrid = TrackerSelector.select("hybrid");
    const appearance = TrackerSelector.select("appearance");

    expect(fast.useKeypoints).toBe(false);
    expect(hybrid.useKeypoints).toBe(true);
    expect(hybrid.useEmbeddingVerification).toBe(false);
    expect(appearance.useEmbeddingVerification).toBe(true);
    expect(ColorAnalyzer.compareHistograms(new Float32Array([1, 0]), new Float32Array([1, 0]))).toBe(1);
  });
});
