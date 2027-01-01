export const MEDIAPIPE_PINNED_VERSION = "0.10.35" as const;
export const LOCAL_MEDIAPIPE_WASM_ROOT = "/mediapipe/wasm";
export const LOCAL_POSE_MODEL_PATH = "/mediapipe/models/pose_landmarker_lite.task";
export const ACTIVEPLAY_MODEL_CACHE = `activeplay-mediapipe-${MEDIAPIPE_PINNED_VERSION}`;

export const EXPECTED_ASSET_SHA256 = {
  poseModel:
    "59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a",
  wasmInternal:
    "6a5c64584c2ab61c763b6e204afbdbc7ce1caf7f5216187322bca8df94f646bc",
} as const;

export interface AssetVerificationResult {
  wasmRoot: string;
  modelUrl: string;
  objectUrlToRevoke: string | null;
  verifiedIntegrity: boolean;
  fromCache: boolean;
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) {
    return null;
  }
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function fetchAndVerifyAsset(
  url: string,
  expectedSha256: string,
  label: string,
  cacheName: string
): Promise<{ buffer: ArrayBuffer; fromCache: boolean; verifiedIntegrity: boolean }> {
  let cache: Cache | undefined;

  if (typeof caches !== "undefined") {
    try {
      cache = await caches.open(cacheName);
      const cached = await cache.match(url);
      if (cached && cached.ok) {
        const buffer = await cached.arrayBuffer();
        const actualHash = await computeSha256Hex(buffer);
        const validCached =
          buffer.byteLength > 0 &&
          (actualHash === null || actualHash === expectedSha256);

        if (validCached) {
          return {
            buffer,
            fromCache: true,
            verifiedIntegrity: actualHash !== null,
          };
        }

        await cache.delete(url);
      } else if (cached) {
        await cache.delete(url);
      }
    } catch {
      // Ignore cache read/delete error; fall back to network/local server fetch
    }
  }

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Missing local MediaPipe ${label} asset at ${url} (HTTP ${response.status}).`
    );
  }

  let responseToCache: Response | undefined;
  if (cache && typeof response.clone === "function") {
    try {
      responseToCache = response.clone();
    } catch {
      responseToCache = undefined;
    }
  }

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength === 0) {
    throw new Error(`MediaPipe ${label} asset at ${url} is empty.`);
  }

  const actualHash = await computeSha256Hex(buffer);
  if (actualHash !== null && actualHash !== expectedSha256) {
    throw new Error(
      `MediaPipe ${label} integrity mismatch at ${url}: expected ${expectedSha256.slice(0, 12)}, got ${actualHash.slice(0, 12)}.`
    );
  }

  if (cache) {
    try {
      const cacheEntry =
        responseToCache ??
        (typeof Response !== "undefined" ? new Response(buffer) : undefined);
      if (cacheEntry) {
        await cache.put(url, cacheEntry);
      }
    } catch {
      // Ignore cache write quota errors
    }
  }

  return {
    buffer,
    fromCache: false,
    verifiedIntegrity: actualHash !== null,
  };
}

/**
 * Verifies local pinned MediaPipe WASM and PoseLandmarker model integrity
 * before initializing the vision runtime, with Cache Storage persistence.
 */
export async function verifyAndResolveLocalPoseAssets(
  wasmRoot = LOCAL_MEDIAPIPE_WASM_ROOT,
  modelPath = LOCAL_POSE_MODEL_PATH
): Promise<AssetVerificationResult> {
  const wasmUrl = `${wasmRoot}/vision_wasm_internal.wasm`;
  const wasmCheck = await fetchAndVerifyAsset(
    wasmUrl,
    EXPECTED_ASSET_SHA256.wasmInternal,
    `WASM (${MEDIAPIPE_PINNED_VERSION})`,
    ACTIVEPLAY_MODEL_CACHE
  );

  const modelCheck = await fetchAndVerifyAsset(
    modelPath,
    EXPECTED_ASSET_SHA256.poseModel,
    `PoseLandmarker model (${MEDIAPIPE_PINNED_VERSION})`,
    ACTIVEPLAY_MODEL_CACHE
  );

  let modelUrl = modelPath;
  let objectUrlToRevoke: string | null = null;
  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    const blob = new Blob([modelCheck.buffer], { type: "application/octet-stream" });
    objectUrlToRevoke = URL.createObjectURL(blob);
    modelUrl = objectUrlToRevoke;
  }

  return {
    wasmRoot,
    modelUrl,
    objectUrlToRevoke,
    verifiedIntegrity: wasmCheck.verifiedIntegrity && modelCheck.verifiedIntegrity,
    fromCache: wasmCheck.fromCache && modelCheck.fromCache,
  };
}
