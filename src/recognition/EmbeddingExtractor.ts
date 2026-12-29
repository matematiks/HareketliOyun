export interface EmbeddingStatus {
  available: boolean;
  cachedOffline: boolean;
  backend: string;
  modelName: string;
  error: string | null;
}

const MEDIAPIPE_WASM_ROOT =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm";
const MEDIAPIPE_WASM_ASSETS = [
  `${MEDIAPIPE_WASM_ROOT}/vision_wasm_internal.js`,
  `${MEDIAPIPE_WASM_ROOT}/vision_wasm_internal.wasm`,
  `${MEDIAPIPE_WASM_ROOT}/vision_wasm_nosimd_internal.js`,
  `${MEDIAPIPE_WASM_ROOT}/vision_wasm_nosimd_internal.wasm`,
];
const MOBILENET_EMBEDDER_MODEL =
  "https://storage.googleapis.com/mediapipe-models/image_embedder/mobilenet_v3_small/float32/1/mobilenet_v3_small.tflite";
const MODEL_CACHE_NAME = "tracking-engine-models-v1";

/**
 * Wraps MediaPipe ImageEmbedder for local instance appearance embeddings,
 * with reusable canvas buffers, Cache Storage offline persistence (model + WASM),
 * and clean fallback when unavailable.
 */
export class EmbeddingExtractor {
  private embedder: {
    embed: (image: HTMLCanvasElement) => {
      embeddings: Array<{ floatEmbedding?: number[] }>;
    };
    close: () => void;
  } | null = null;
  private cropCanvas: HTMLCanvasElement | null = null;
  private cropCtx: CanvasRenderingContext2D | null = null;
  private tempCanvas: HTMLCanvasElement | null = null;
  private tempCtx: CanvasRenderingContext2D | null = null;
  private objectUrls: string[] = [];
  private initializing = false;
  private inFlight = false;
  private latestResult: {
    objectId: string;
    frameId: number;
    embedding: Float32Array;
  } | null = null;
  private status: EmbeddingStatus = {
    available: false,
    cachedOffline: false,
    backend: "none",
    modelName: "mobilenet_v3_small",
    error: null,
  };

  public getStatus(): EmbeddingStatus {
    return { ...this.status };
  }

  public async initialize(delegate: "GPU" | "CPU" = "GPU"): Promise<EmbeddingStatus> {
    if (this.embedder) return this.getStatus();
    if (this.initializing) return this.getStatus();
    if (typeof window === "undefined" || typeof document === "undefined") {
      this.status.error = "DOM unavailable (headless test environment).";
      return this.getStatus();
    }

    this.initializing = true;
    try {
      const vision = await import("@mediapipe/tasks-vision");

      // Warm Cache Storage for WASM + JS loader assets so offline startup works after first run
      await this.warmCache(MEDIAPIPE_WASM_ASSETS);

      const filesetResolver = await vision.FilesetResolver.forVisionTasks(
        MEDIAPIPE_WASM_ROOT
      );

      // Cache/read model from Cache Storage for offline support
      const modelUrl = await this.resolveCachedModelUrl(MOBILENET_EMBEDDER_MODEL);

      const imageEmbedder = await vision.ImageEmbedder.createFromOptions(
        filesetResolver,
        {
          baseOptions: {
            modelAssetPath: modelUrl,
            delegate,
          },
          l2Normalize: true,
          quantize: false,
        }
      );

      this.embedder = imageEmbedder;
      this.cropCanvas = document.createElement("canvas");
      this.cropCanvas.width = 128;
      this.cropCanvas.height = 128;
      this.cropCtx = this.cropCanvas.getContext("2d");

      this.tempCanvas = document.createElement("canvas");
      this.tempCtx = this.tempCanvas.getContext("2d");

      const modelCached = await this.isModelCached(MOBILENET_EMBEDDER_MODEL);
      const wasmCached = await this.isModelCached(MEDIAPIPE_WASM_ASSETS[0]!);

      this.status = {
        available: true,
        cachedOffline: modelCached && wasmCached,
        backend: delegate === "GPU" ? "MediaPipe-WebGL" : "MediaPipe-WASM",
        modelName: "mobilenet_v3_small",
        error: null,
      };
    } catch (err) {
      if (delegate === "GPU") {
        this.initializing = false;
        return this.initialize("CPU");
      }
      this.status = {
        available: false,
        cachedOffline: false,
        backend: "fallback-features",
        modelName: "mobilenet_v3_small",
        error: err instanceof Error ? err.message : "Embedding model load failed.",
      };
    } finally {
      this.initializing = false;
    }

    return this.getStatus();
  }

  /**
   * Non-blocking single-flight embedding request:
   * - Never queues multiple concurrent jobs (drops if one is already in flight).
   * - Yields to the browser event loop before running embedder so lightweight tracking is not blocked.
   * - Tags result with (objectId, frameId) so stale results never overwrite newer state.
   */
  public requestEmbeddingAsync(
    imageData: ImageData,
    roi: { x: number; y: number; w: number; h: number },
    objectId: string,
    frameId: number
  ): void {
    if (this.inFlight || !this.embedder) return;
    this.inFlight = true;

    // Copy only the small ROI pixels or defer inference off the current frame's critical path
    setTimeout(() => {
      try {
        const emb = this.extractEmbedding(imageData, roi);
        if (emb) {
          this.latestResult = { objectId, frameId, embedding: emb };
        }
      } finally {
        this.inFlight = false;
      }
    }, 0);
  }

  public consumeLatestResult(
    expectedObjectId: string,
    minFrameId = 0
  ): Float32Array | null {
    if (!this.latestResult) return null;
    if (
      this.latestResult.objectId !== expectedObjectId ||
      this.latestResult.frameId < minFrameId
    ) {
      return null;
    }
    const emb = this.latestResult.embedding;
    this.latestResult = null;
    return emb;
  }

  public isBusy(): boolean {
    return this.inFlight;
  }

  public extractEmbedding(
    imageData: ImageData,
    roi: { x: number; y: number; w: number; h: number }
  ): Float32Array | null {
    if (!this.embedder || !this.cropCanvas || !this.cropCtx) {
      return null;
    }

    if (!this.tempCanvas) {
      this.tempCanvas = document.createElement("canvas");
      this.tempCtx = this.tempCanvas.getContext("2d");
    }
    if (!this.tempCtx) return null;

    if (
      this.tempCanvas.width !== imageData.width ||
      this.tempCanvas.height !== imageData.height
    ) {
      this.tempCanvas.width = imageData.width;
      this.tempCanvas.height = imageData.height;
    }

    this.tempCtx.putImageData(imageData, 0, 0);

    this.cropCtx.clearRect(0, 0, 128, 128);
    this.cropCtx.drawImage(
      this.tempCanvas,
      roi.x,
      roi.y,
      Math.max(1, roi.w),
      Math.max(1, roi.h),
      0,
      0,
      128,
      128
    );

    try {
      const result = this.embedder.embed(this.cropCanvas);
      const vec = result.embeddings[0]?.floatEmbedding;
      if (!vec || vec.length === 0) return null;
      return new Float32Array(vec);
    } catch {
      return null;
    }
  }

  public static cosineSimilarity(a: Float32Array, b: Float32Array): number {
    const len = Math.min(a.length, b.length);
    if (len === 0) return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < len; i++) {
      const va = a[i] ?? 0;
      const vb = b[i] ?? 0;
      dot += va * vb;
      normA += va * va;
      normB += vb * vb;
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    if (denom < 1e-8) return 0;
    return Math.max(0, Math.min(1, dot / denom));
  }

  private async warmCache(urls: string[]): Promise<void> {
    if (typeof caches === "undefined") return;
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      await Promise.all(
        urls.map(async (url) => {
          const existing = await cache.match(url);
          if (!existing) {
            const resp = await fetch(url);
            if (resp.ok) {
              await cache.put(url, resp);
            }
          }
        })
      );
    } catch {
      // Offline or opaque response; continue gracefully
    }
  }

  private async resolveCachedModelUrl(url: string): Promise<string> {
    if (typeof caches === "undefined") return url;
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const cached = await cache.match(url);
      if (cached) {
        const blob = await cached.blob();
        const objUrl = URL.createObjectURL(blob);
        this.objectUrls.push(objUrl);
        return objUrl;
      }
      const response = await fetch(url);
      if (response.ok) {
        await cache.put(url, response.clone());
      }
      return url;
    } catch {
      return url;
    }
  }

  private async isModelCached(url: string): Promise<boolean> {
    if (typeof caches === "undefined") return false;
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const match = await cache.match(url);
      return Boolean(match);
    } catch {
      return false;
    }
  }

  public dispose(): void {
    this.embedder?.close();
    this.embedder = null;
    for (const url of this.objectUrls) {
      URL.revokeObjectURL(url);
    }
    this.objectUrls = [];
  }
}
