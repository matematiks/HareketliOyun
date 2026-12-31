export type MotionFilterProfileName = "action" | "balanced" | "raw";

export interface FilterTuning {
  minCutoff: number;
  beta: number;
  dCutoff: number;
}

export interface MotionFilterProfile {
  name: MotionFilterProfileName;
  label: string;
  filteringEnabled: boolean;
  /** Core joints (head, shoulders, hips) */
  xyFilter: FilterTuning;
  /** Fast-moving limb joints (elbows, wrists, hands, knees, ankles, feet) */
  limbXyFilter: FilterTuning;
  zFilter: FilterTuning;
  velocitySmoothingAlpha: number;
}

export const MOTION_FILTER_PROFILES: Record<
  MotionFilterProfileName,
  MotionFilterProfile
> = {
  action: {
    name: "action",
    label: "Action (Low Latency)",
    filteringEnabled: true,
    xyFilter: { minCutoff: 2.6, beta: 0.5, dCutoff: 1.8 },
    limbXyFilter: { minCutoff: 3.6, beta: 1.25, dCutoff: 2.5 },
    zFilter: { minCutoff: 2.0, beta: 0.35, dCutoff: 1.8 },
    velocitySmoothingAlpha: 0.7,
  },
  balanced: {
    name: "balanced",
    label: "Balanced",
    filteringEnabled: true,
    xyFilter: { minCutoff: 1.6, beta: 0.14, dCutoff: 1.2 },
    limbXyFilter: { minCutoff: 1.6, beta: 0.14, dCutoff: 1.2 },
    zFilter: { minCutoff: 1.1, beta: 0.05, dCutoff: 1.0 },
    velocitySmoothingAlpha: 0.45,
  },
  raw: {
    name: "raw",
    label: "Raw (No OneEuroFilter)",
    filteringEnabled: false,
    xyFilter: { minCutoff: 100, beta: 0, dCutoff: 1.0 },
    limbXyFilter: { minCutoff: 100, beta: 0, dCutoff: 1.0 },
    zFilter: { minCutoff: 100, beta: 0, dCutoff: 1.0 },
    velocitySmoothingAlpha: 1.0,
  },
};

export function getMotionFilterProfile(
  name: MotionFilterProfileName
): MotionFilterProfile {
  const p = MOTION_FILTER_PROFILES[name];
  return {
    ...p,
    xyFilter: { ...p.xyFilter },
    limbXyFilter: { ...p.limbXyFilter },
    zFilter: { ...p.zFilter },
  };
}
