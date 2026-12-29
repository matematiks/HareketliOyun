import type { RuntimeBackendDetails } from "../core/TrackingState.ts";
import {
  EmbeddingExtractor,
  type EmbeddingStatus,
} from "../recognition/EmbeddingExtractor.ts";
import { RuntimeSelector, type RuntimeCapabilities } from "./RuntimeSelector.ts";

export class ModelManager {
  private embeddingExtractor = new EmbeddingExtractor();
  private capabilities: RuntimeCapabilities | null = null;

  public async initialize(enableEmbeddingModel = true): Promise<{
    capabilities: RuntimeCapabilities;
    embeddingStatus: EmbeddingStatus;
  }> {
    this.capabilities = await RuntimeSelector.detect();

    let embeddingStatus = this.embeddingExtractor.getStatus();
    if (enableEmbeddingModel) {
      const delegate = this.capabilities.hasWebGL2 ? "GPU" : "CPU";
      embeddingStatus = await this.embeddingExtractor.initialize(delegate);
    }

    return {
      capabilities: this.capabilities,
      embeddingStatus,
    };
  }

  public getEmbeddingExtractor(): EmbeddingExtractor {
    return this.embeddingExtractor;
  }

  public getCapabilities(): RuntimeCapabilities | null {
    return this.capabilities;
  }

  public getRuntimeDetails(): RuntimeBackendDetails {
    const caps = this.capabilities;
    const supported: string[] = [];
    if (caps?.hasWebGPU) supported.push("WebGPU");
    if (caps?.hasWebGL2) supported.push("WebGL2");
    if (caps?.hasWasm ?? true) supported.push("WASM");
    supported.push("CPU-JS");

    const emb = this.embeddingExtractor.getStatus();
    const initialized = ["CPU-TypedArray"];
    if (emb.available) {
      initialized.push(emb.backend);
    }

    const activeExecution = emb.available
      ? `CV: CPU-JS | Embed: ${emb.backend}`
      : "CV: CPU-JS | Embed: fallback/off";

    return {
      supported,
      initialized,
      activeExecution,
    };
  }

  public getActiveBackendLabel(): string {
    return this.getRuntimeDetails().activeExecution;
  }

  public dispose(): void {
    this.embeddingExtractor.dispose();
  }
}
