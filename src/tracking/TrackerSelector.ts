import type { TrackingComparisonMode } from "../core/TrackingConfig.ts";

export interface TrackerStrategy {
  mode: TrackingComparisonMode;
  useOpticalFlow: boolean;
  useMultiScaleTemplate: boolean;
  useKeypoints: boolean;
  useEmbeddingVerification: boolean;
  weights: {
    color: number;
    template: number;
    edge: number;
    keypoint: number;
    embedding: number;
  };
  searchRadiusNorm: number;
  methodLabel: string;
}

export class TrackerSelector {
  public static select(mode: TrackingComparisonMode): TrackerStrategy {
    switch (mode) {
      case "fast":
        return {
          mode: "fast",
          useOpticalFlow: true,
          useMultiScaleTemplate: false,
          useKeypoints: false,
          useEmbeddingVerification: false,
          weights: {
            color: 0.45,
            template: 0.4,
            edge: 0.15,
            keypoint: 0,
            embedding: 0,
          },
          searchRadiusNorm: 0.06,
          methodLabel: "fast-flow+ncc",
        };
      case "appearance":
        return {
          mode: "appearance",
          useOpticalFlow: true,
          useMultiScaleTemplate: true,
          useKeypoints: true,
          useEmbeddingVerification: true,
          weights: {
            color: 0.25,
            template: 0.25,
            edge: 0.2,
            keypoint: 0.15,
            embedding: 0.15,
          },
          searchRadiusNorm: 0.1,
          methodLabel: "appearance-shape+embed+kp",
        };
      case "hybrid":
      default:
        return {
          mode: "hybrid",
          useOpticalFlow: true,
          useMultiScaleTemplate: true,
          useKeypoints: true,
          useEmbeddingVerification: false,
          weights: {
            color: 0.35,
            template: 0.3,
            edge: 0.2,
            keypoint: 0.15,
            embedding: 0,
          },
          searchRadiusNorm: 0.08,
          methodLabel: "hybrid-flow+ncc+color+kp",
        };
    }
  }
}
