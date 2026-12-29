# Tracking Engine v1 — Local Hybrid Object Recognition & Tracking Engine

Browser-based, client-side only object recognition and tracking engine built with **Vite + TypeScript** (strict mode) for Safari and Chrome.

## Architecture (6 Layers)

1. **Camera Layer (`src/camera/`)**: `CameraManager` + `FrameProvider` using `getUserMedia`, `requestVideoFrameCallback` (with `requestAnimationFrame` fallback), mirrored frame acquisition in top-left `[0, 1]` coordinates, and full track cleanup on stop.
2. **Object Recognition & Automatic Enrollment (`src/recognition/`)**:
   - `CandidateDetector`: Adaptive background model + YCbCr/HSV skin-tone suppression (to isolate held objects from hands) + 4-connected component isolation + Laplacian sharpness & centroid stability gating.
   - `EnrollmentManager`: 8-state machine (`IDLE → CAMERA_READY → WAITING_FOR_OBJECT → OBJECT_CANDIDATE → SAMPLE_COLLECTION → PROFILE_VALIDATION → OBJECT_LOCKED → TRACKING`) with a fixed upper-right target zone (repositionable) that disappears once the object is locked.
   - `ColorAnalyzer`, `FeatureExtractor` (24×24 NCC template, 8-bin Sobel edge histogram, 64-bit BRIEF keypoints), and `EmbeddingExtractor` (`@mediapipe/tasks-vision` `ImageEmbedder` with Cache Storage persistence).
3. **Hybrid Tracking (`src/tracking/`)**: `OpticalFlowTracker` (sparse Lucas-Kanade), `TemplateTracker` (multi-scale NCC), `FeatureTracker`, `TrackerSelector` (distinct `hybrid`, `appearance`, `fast` strategies), and `HybridTracker` reporting separate `confidence` and `trackingQuality`.
4. **Lost & Re-Identification (`src/reidentification/`)**:
   - `ReIdentifier`: Full-frame coarse-to-fine proposal scan against the frozen reference profile with 2-frame spatial consistency before re-locking.
   - `ProfileManager`: Online profile update safety gate blocking updates during `lost`/`reacquiring` or below confidence/quality thresholds while keeping `referenceSamples` and `referenceHistogram` frozen.
5. **Motion & Coordinates (`src/motion/`)**: `OneEuroFilter` / `BboxOneEuroFilter`, `VelocityEstimator` (normalized units/sec), and `CoordinateNormalizer`.
6. **Public `TrackingState` API & Debug Console (`src/core/`, `src/debug/`)**: Game-agnostic `TrackingEngine`, 14-metric `TelemetryPanel`, `CameraPreview`, mouse/touch simulation mode, and 10 manual test scenarios.

## Privacy & Offline Operation

- **Zero camera data leaves the browser.** No frames, crops, or profiles are uploaded.
- **Initial network dependency:** Only `@mediapipe/tasks-vision` WASM + `mobilenet_v3_small.tflite` (loaded from jsDelivr / Google Storage on first run if `enableEmbeddingModel` is enabled) and cached in browser `Cache Storage` (`tracking-engine-models-v1`) for subsequent offline operation. If offline before caching, the engine falls back cleanly to local CV features (`ColorAnalyzer` + `FeatureExtractor`).

## Commands

```bash
npm install
npm test
npm run build
npm run dev
```

## Known Limitations

- Deformable fabrics and highly flexible objects are outside initial optimization scope.
- Category labels are optional/supporting; primary identity is instance appearance.
- Real-device FPS and Safari/Chrome camera benchmarks must be recorded on the target MacBook Air M4 using the debug console's 10-scenario checklist (headless VM tests verify synthetic CV logic, state transitions, and build integrity).
