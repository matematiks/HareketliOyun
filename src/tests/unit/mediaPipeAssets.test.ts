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

  it("never writes corrupted network assets into Cache Storage when SHA-256 fails", async () => {
    const badBytes = new Uint8Array([9, 9, 9]).buffer;
    const putMock = vi.fn().mockResolvedValue(undefined);
    const deleteMock = vi.fn().mockResolvedValue(true);

    vi.stubGlobal("caches", {
      open: vi.fn().mockResolvedValue({
        match: vi.fn().mockResolvedValue(undefined),
        put: putMock,
        delete: deleteMock,
      }),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(badBytes),
        clone: () => ({ ok: true, arrayBuffer: () => Promise.resolve(badBytes) }),
      })
    );

    const wrongDigest = new Uint8Array(32).fill(0xab).buffer;
    vi.stubGlobal("crypto", {
      subtle: { digest: vi.fn().mockResolvedValue(wrongDigest) },
    });

    await expect(verifyAndResolveLocalPoseAssets()).rejects.toThrow(
      /integrity mismatch/
    );
    expect(putMock).not.toHaveBeenCalled();
  });

  it("deletes corrupted Cache Storage entry and retries network fetch once before caching valid asset", async () => {
    const corruptBytes = new Uint8Array([1, 2, 3]).buffer;
    const validWasmBytes = new Uint8Array([10, 20, 30]).buffer;
    const validModelBytes = new Uint8Array([40, 50, 60]).buffer;

    const wasmDigest = Uint8Array.from(
      EXPECTED_ASSET_SHA256.wasmInternal.match(/.{2}/g)!.map((h) => parseInt(h, 16))
    ).buffer;
    const modelDigest = Uint8Array.from(
      EXPECTED_ASSET_SHA256.poseModel.match(/.{2}/g)!.map((h) => parseInt(h, 16))
    ).buffer;
    const wrongDigest = new Uint8Array(32).fill(0xcd).buffer;

    const matchMock = vi
      .fn()
      // 1st asset (wasm) hits corrupted cache entry
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(corruptBytes),
      })
      // 2nd asset (model) misses cache
      .mockResolvedValueOnce(undefined);

    const putMock = vi.fn().mockResolvedValue(undefined);
    const deleteMock = vi.fn().mockResolvedValue(true);

    vi.stubGlobal("caches", {
      open: vi.fn().mockResolvedValue({
        match: matchMock,
        put: putMock,
        delete: deleteMock,
      }),
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(validWasmBytes),
        clone: () => ({ ok: true, arrayBuffer: () => Promise.resolve(validWasmBytes) }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(validModelBytes),
        clone: () => ({ ok: true, arrayBuffer: () => Promise.resolve(validModelBytes) }),
      });

    vi.stubGlobal("fetch", fetchMock);

    const digestMock = vi
      .fn()
      // 1st call: cached wasm hash check -> mismatch
      .mockResolvedValueOnce(wrongDigest)
      // 2nd call: retried network wasm hash check -> valid
      .mockResolvedValueOnce(wasmDigest)
      // 3rd call: network model hash check -> valid
      .mockResolvedValueOnce(modelDigest);

    vi.stubGlobal("crypto", { subtle: { digest: digestMock } });
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn().mockReturnValue("blob:recovered-pose-model"),
      revokeObjectURL: vi.fn(),
    });

    const resolved = await verifyAndResolveLocalPoseAssets();
    expect(deleteMock).toHaveBeenCalledTimes(1);
    expect(deleteMock).toHaveBeenCalledWith(
      `${LOCAL_MEDIAPIPE_WASM_ROOT}/vision_wasm_internal.wasm`
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(putMock).toHaveBeenCalledTimes(2);
    expect(resolved.fromCache).toBe(false);
    expect(resolved.verifiedIntegrity).toBe(true);
    expect(resolved.modelUrl).toBe("blob:recovered-pose-model");
  });

  it("deletes corrupted cache entry and fails without caching if single network retry also fails integrity", async () => {
    const corruptBytes = new Uint8Array([7, 7, 7]).buffer;
    const deleteMock = vi.fn().mockResolvedValue(true);
    const putMock = vi.fn().mockResolvedValue(undefined);

    vi.stubGlobal("caches", {
      open: vi.fn().mockResolvedValue({
        match: vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          arrayBuffer: () => Promise.resolve(corruptBytes),
        }),
        put: putMock,
        delete: deleteMock,
      }),
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: () => Promise.resolve(corruptBytes),
      clone: () => ({ ok: true, arrayBuffer: () => Promise.resolve(corruptBytes) }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const wrongDigest = new Uint8Array(32).fill(0xef).buffer;
    vi.stubGlobal("crypto", {
      subtle: { digest: vi.fn().mockResolvedValue(wrongDigest) },
    });

    await expect(verifyAndResolveLocalPoseAssets()).rejects.toThrow(
      /integrity mismatch/
    );
    expect(deleteMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(putMock).not.toHaveBeenCalled();
  });
});
