import type { NormalizedBoundingBox } from "../core/TrackingState.ts";
import { ColorAnalyzer } from "../recognition/ColorAnalyzer.ts";
import { FeatureExtractor } from "../recognition/FeatureExtractor.ts";
import type {
  ObjectProfile,
  ObjectViewProfile,
} from "../reidentification/ObjectProfile.ts";

export interface FeatureMatchScores {
  colorScore: number;
  edgeScore: number;
  keypointScore: number;
  templateScore: number;
  aspectScore: number;
}

export class FeatureTracker {
  public evaluateRegion(
    imageData: ImageData,
    bbox: NormalizedBoundingBox,
    profile: ObjectProfile,
    includeKeypoints: boolean
  ): FeatureMatchScores {
    const activeView = profile.views.find(
      (v) => v.viewId === profile.activeViewId
    );
    if (activeView) {
      return this.evaluateView(
        imageData,
        bbox,
        activeView,
        profile.sharedGeometry.aspectRatio,
        includeKeypoints
      );
    }

    const { width, height, data } = imageData;
    const roi = {
      x: Math.max(0, Math.floor(bbox.x * width)),
      y: Math.max(0, Math.floor(bbox.y * height)),
      w: Math.max(6, Math.floor(bbox.width * width)),
      h: Math.max(6, Math.floor(bbox.height * height)),
    };

    const { histogram } = ColorAnalyzer.extractProfile(data, width, height, roi);
    const refColor = ColorAnalyzer.compareHistograms(
      histogram,
      profile.referenceHistogram
    );
    const adaptColor = ColorAnalyzer.compareHistograms(
      histogram,
      profile.adaptiveHistogram
    );
    const colorScore = Math.max(refColor, adaptColor * 0.95);

    const feat = FeatureExtractor.extract(data, width, height, roi);
    const edgeScore = FeatureExtractor.compareEdgeHistograms(
      feat.edgeHistogram,
      profile.adaptiveEdgeHistogram
    );

    const refTemplate = profile.referenceSamples[0]
      ? FeatureExtractor.compareTemplates(
          feat.template,
          profile.referenceSamples[0].features.template
        )
      : 0;
    const adaptTemplate = FeatureExtractor.compareTemplates(
      feat.template,
      profile.adaptiveTemplate
    );
    const templateScore = Math.max(refTemplate, adaptTemplate);

    let keypointScore = 0;
    if (includeKeypoints && profile.referenceSamples[0]) {
      keypointScore = FeatureExtractor.compareKeypoints(
        feat.keypoints,
        profile.referenceSamples[0].features.keypoints
      );
    }

    const ratioDelta = Math.abs(feat.aspectRatio - profile.aspectRatio);
    const aspectScore = Math.max(
      0,
      Math.min(1, 1 - ratioDelta / Math.max(0.5, profile.aspectRatio))
    );

    return {
      colorScore,
      edgeScore,
      keypointScore,
      templateScore,
      aspectScore,
    };
  }

  public evaluateView(
    imageData: ImageData,
    bbox: NormalizedBoundingBox,
    view: ObjectViewProfile,
    sharedAspectRatio: number,
    includeKeypoints: boolean
  ): FeatureMatchScores {
    const { width, height, data } = imageData;
    const roi = {
      x: Math.max(0, Math.floor(bbox.x * width)),
      y: Math.max(0, Math.floor(bbox.y * height)),
      w: Math.max(6, Math.floor(bbox.width * width)),
      h: Math.max(6, Math.floor(bbox.height * height)),
    };

    const { histogram } = ColorAnalyzer.extractProfile(data, width, height, roi);
    const refColor = ColorAnalyzer.compareHistograms(
      histogram,
      view.referenceHistogram
    );
    const adaptColor = ColorAnalyzer.compareHistograms(
      histogram,
      view.adaptiveHistogram
    );
    const colorScore = Math.max(refColor, adaptColor * 0.95);

    const feat = FeatureExtractor.extract(data, width, height, roi);
    const edgeScore = FeatureExtractor.compareEdgeHistograms(
      feat.edgeHistogram,
      view.adaptiveEdgeHistogram
    );

    const refTemplate = FeatureExtractor.compareTemplates(
      feat.template,
      view.template
    );
    const adaptTemplate = FeatureExtractor.compareTemplates(
      feat.template,
      view.adaptiveTemplate
    );
    const templateScore = Math.max(refTemplate, adaptTemplate);

    let keypointScore = 0;
    if (includeKeypoints && view.keypoints.length > 0) {
      keypointScore = FeatureExtractor.compareKeypoints(
        feat.keypoints,
        view.keypoints
      );
    }

    const ratioDelta = Math.abs(feat.aspectRatio - sharedAspectRatio);
    const aspectScore = Math.max(
      0,
      Math.min(1, 1 - ratioDelta / Math.max(0.5, sharedAspectRatio))
    );

    return {
      colorScore,
      edgeScore,
      keypointScore,
      templateScore,
      aspectScore,
    };
  }
}
