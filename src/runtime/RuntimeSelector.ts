export type AccelerationBackend = "webgpu" | "webgl" | "wasm-cpu";

export interface RuntimeCapabilities {
  selectedBackend: AccelerationBackend;
  hasWebGPU: boolean;
  hasWebGL2: boolean;
  hasWasm: boolean;
  hasOffscreenCanvas: boolean;
  hasRequestVideoFrameCallback: boolean;
  hasWebWorkers: boolean;
  hasCacheStorage: boolean;
}

export class RuntimeSelector {
  public static async detect(): Promise<RuntimeCapabilities> {
    const hasWasm = typeof WebAssembly !== "undefined";
    const hasOffscreenCanvas = typeof OffscreenCanvas !== "undefined";
    const hasWebWorkers = typeof Worker !== "undefined";
    const hasCacheStorage = typeof caches !== "undefined";

    let hasWebGPU = false;
    if (typeof navigator !== "undefined" && "gpu" in navigator) {
      try {
        const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
        const adapter = gpu ? await gpu.requestAdapter() : null;
        hasWebGPU = Boolean(adapter);
      } catch {
        hasWebGPU = false;
      }
    }

    let hasWebGL2 = false;
    if (typeof document !== "undefined") {
      try {
        const canvas = document.createElement("canvas");
        hasWebGL2 = Boolean(canvas.getContext("webgl2") || canvas.getContext("webgl"));
      } catch {
        hasWebGL2 = false;
      }
    }

    const hasRequestVideoFrameCallback =
      typeof HTMLVideoElement !== "undefined" &&
      "requestVideoFrameCallback" in HTMLVideoElement.prototype;

    const selectedBackend: AccelerationBackend = hasWebGPU
      ? "webgpu"
      : hasWebGL2
        ? "webgl"
        : "wasm-cpu";

    return {
      selectedBackend,
      hasWebGPU,
      hasWebGL2,
      hasWasm,
      hasOffscreenCanvas,
      hasRequestVideoFrameCallback,
      hasWebWorkers,
      hasCacheStorage,
    };
  }
}
