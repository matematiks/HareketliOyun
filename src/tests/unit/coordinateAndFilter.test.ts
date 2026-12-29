import { describe, expect, it } from "vitest";
import { CoordinateNormalizer } from "../../motion/CoordinateNormalizer.ts";
import { OneEuroFilter } from "../../motion/OneEuroFilter.ts";
import { VelocityEstimator } from "../../motion/VelocityEstimator.ts";

describe("CoordinateNormalizer", () => {
  it("clamps and normalizes bounding boxes within [0, 1]", () => {
    const norm = CoordinateNormalizer.normalizeBbox({
      x: -0.2,
      y: 0.9,
      width: 0.3,
      height: 0.3,
    });
    expect(norm.x).toBe(0);
    expect(norm.y).toBeCloseTo(0.7, 3);
    expect(norm.width).toBe(0.3);
    expect(norm.height).toBe(0.3);
  });

  it("mirrors X coordinates consistently", () => {
    expect(CoordinateNormalizer.mirrorX(0.2)).toBeCloseTo(0.8, 4);
    expect(CoordinateNormalizer.mirrorX(0.8)).toBeCloseTo(0.2, 4);
  });

  it("converts pixel boxes to normalized top-left coordinates", () => {
    const box = CoordinateNormalizer.pixelToNormalized(
      { x: 160, y: 60, width: 80, height: 120 },
      320,
      240
    );
    expect(box).toEqual({ x: 0.5, y: 0.25, width: 0.25, height: 0.5 });
  });
});

describe("OneEuroFilter", () => {
  it("reduces small stationary jitter while tracking fast steps", () => {
    const filter = new OneEuroFilter(1.0, 0.05, 1.0);
    const v1 = filter.filter(0.5, 0);
    const v2 = filter.filter(0.52, 16);
    const v3 = filter.filter(0.49, 32);
    expect(v1).toBe(0.5);
    expect(Math.abs(v2 - 0.5)).toBeLessThan(0.02);
    expect(Math.abs(v3 - 0.5)).toBeLessThan(0.02);

    // Fast movement should respond rapidly
    const vFast1 = filter.filter(0.85, 48);
    const vFast2 = filter.filter(0.85, 64);
    expect(vFast1).toBeGreaterThan(0.53);
    expect(vFast2).toBeGreaterThan(vFast1);
    expect(vFast2).toBeGreaterThan(0.56);
  });
});

describe("VelocityEstimator", () => {
  it("computes velocity in normalized units per second", () => {
    const vel = new VelocityEstimator();
    vel.update(0.2, 0.3, 1000);
    const out = vel.update(0.4, 0.3, 1500); // +0.2 in 0.5s => 0.4/s smoothed with alpha=0.45
    expect(out.vx).toBeCloseTo(0.18, 2);
    expect(out.vy).toBeCloseTo(0, 4);
  });
});
