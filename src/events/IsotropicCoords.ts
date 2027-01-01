import type { ContinuousMotionState } from "../human/MotionOutputAPI.ts";

export const REFERENCE_ASPECT_RATIO = 4 / 3;

export function resolveAspectRatio(state: ContinuousMotionState): number {
  const ar = state.coordinateSpace.aspectRatio;
  return Number.isFinite(ar) && ar > 0 ? ar : REFERENCE_ASPECT_RATIO;
}

/**
 * Converts normalized X [0, 1] into vertical-height-equivalent isotropic units
 * so horizontal measurements match physical proportions across 4:3, 16:9, etc.
 */
export function toIsotropicX(xNorm: number, aspectRatio: number): number {
  return xNorm * aspectRatio;
}

/**
 * Converts horizontal normalized velocity (width-units/s) into isotropic units/s.
 */
export function toIsotropicVx(vxNorm: number, aspectRatio: number): number {
  return vxNorm * aspectRatio;
}

/**
 * Resolves torso scale in isotropic (vertical-height-equivalent) units.
 *
 * When hips are unavailable, shoulder width is scaled by `1.15 / REFERENCE_ASPECT_RATIO`
 * so that at 4:3 the fallback matches the historical `shoulderWidth * 1.15` value while
 * remaining aspect-ratio invariant across 4:3 and 16:9.
 */
export function resolveIsotropicBodyScale(state: ContinuousMotionState): number {
  if (state.bodyScale !== null && state.bodyScale > 0.08) {
    return state.bodyScale;
  }
  const ls = state.joints.left_shoulder;
  const rs = state.joints.right_shoulder;
  if (ls.valid && rs.valid && ls.position && rs.position) {
    const aspect = resolveAspectRatio(state);
    const sw = Math.hypot(
      (ls.position.x - rs.position.x) * aspect,
      ls.position.y - rs.position.y
    );
    const scaled = sw * (1.15 / REFERENCE_ASPECT_RATIO);
    if (scaled > 0.06) return scaled;
  }
  return 0.25;
}
