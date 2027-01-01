import { afterEach, describe, expect, it, vi } from "vitest";
import pkg from "../../../package.json";
import {
  EXPECTED_ASSET_SHA256,
  LOCAL_MEDIAPIPE_WASM_ROOT,
  LOCAL_POSE_MODEL_PATH,
  MEDIAPIPE_PINNED_VERSION,
  verifyAndResolveLocalPoseAssets,
} from "../../human/MediaPipeAssets.ts";

describe("MediaPipe Version Pinning & Asset Integrity (Step 1)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("pins @mediapipe/tasks-vision exact version 0.10.35 without caret and uses local paths", () => {
    expect(pkg.dependencies["@mediapipe/tasks-vision"]).toBe(MEDIAPIPE_PINNED_VERSION);
    expect(MEDIAPIPE_PINNED_VERSION).toBe("0.10.35");
    expect(LOCAL_MEDIAPIPE_WASM_ROOT.startsWith("/")).toBe(true);
    expect(LOCAL_POSE_MODEL_PATH.startsWith("/")).toBe(true);
  });

  it("rejects missing local assets with clear error message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 404 })
    );

    await expect(verifyAndResolveLocalPoseAssets()).rejects.toThrow(
      /Missing local MediaPipe.*HTTP 404/
    );
  });

  it("rejects asset hash mismatch when crypto.subtle is available", async () => {
    const fakeBytes = new Uint8Array([1, 2, 3, 4]).buffer;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(fakeBytes),
        clone: () => ({ ok: true, arrayBuffer: () => Promise.resolve(fakeBytes) }),
      })
    );

    await expect(verifyAndResolveLocalPoseAssets()).rejects.toThrow(
      /integrity mismatch/
    );
  });

  it("verifies integrity when SHA-256 matches expected hashes", async () => {
    const fakeBytes = new Uint8Array([10, 20, 30]).buffer;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(fakeBytes),
        clone: () => ({ ok: true, arrayBuffer: () => Promise.resolve(fakeBytes) }),
      })
    );

    const wasmDigest = Uint8Array.from(
      EXPECTED_ASSET_SHA256.wasmInternal.match(/.{2}/g)!.map((h) => parseInt(h, 16))
    ).buffer;
    const modelDigest = Uint8Array.from(
      EXPECTED_ASSET_SHA256.poseModel.match(/.{2}/g)!.map((h) => parseInt(h, 16))
    ).buffer;

    const digestMock = vi
      .fn()
      .mockResolvedValueOnce(wasmDigest)
      .mockResolvedValueOnce(modelDigest);

    vi.stubGlobal("crypto", { subtle: { digest: digestMock } });
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn().mockReturnValue("blob:local-pose-model"),
      revokeObjectURL: vi.fn(),
    });

    const resolved = await verifyAndResolveLocalPoseAssets();
    expect(resolved.wasmRoot).toBe(LOCAL_MEDIAPIPE_WASM_ROOT);
    expect(resolved.modelUrl).toBe("blob:local-pose-model");
    expect(resolved.verifiedIntegrity).toBe(true);
  });
});
