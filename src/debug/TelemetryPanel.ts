import type { TelemetrySnapshot } from "../core/TrackingState.ts";

export class TelemetryPanel {
  private container: HTMLElement;

  constructor(container: HTMLElement) {
    this.container = container;
  }

  public update(snapshot: TelemetrySnapshot): void {
    const { state, enrollment } = snapshot;
    const color = state.colorProfile;
    const colorSwatch = color
      ? `hsl(${color.dominantHue}, ${Math.round(color.dominantSaturation * 100)}%, ${Math.round(color.dominantValue * 50 + 15)}%)`
      : "#334155";

    const confPct = Math.round(state.confidence * 100);
    const qualPct = Math.round(state.trackingQuality * 100);

    this.container.innerHTML = `
      <div class="telemetry-grid">
        <div class="tele-card">
          <span class="tele-label">1. STATUS</span>
          <span class="tele-value status-${state.status}">${state.status.toUpperCase()}${snapshot.isSimulated ? " (SIM)" : ""}</span>
        </div>
        <div class="tele-card">
          <span class="tele-label">2. TRACKING METHOD</span>
          <span class="tele-value mono">${state.trackingMethod}</span>
        </div>
        <div class="tele-card">
          <span class="tele-label">3. CONFIDENCE</span>
          <div class="bar-row">
            <div class="bar-bg"><div class="bar-fill conf" style="width:${confPct}%"></div></div>
            <span class="mono">${confPct}%</span>
          </div>
        </div>
        <div class="tele-card">
          <span class="tele-label">4. TRACKING QUALITY</span>
          <div class="bar-row">
            <div class="bar-bg"><div class="bar-fill qual" style="width:${qualPct}%"></div></div>
            <span class="mono">${qualPct}%</span>
          </div>
        </div>
        <div class="tele-card">
          <span class="tele-label">5. FPS</span>
          <span class="tele-value mono">${snapshot.fps}</span>
        </div>
        <div class="tele-card">
          <span class="tele-label">6. PROCESS / FRAME INTERVAL (P95)</span>
          <span class="tele-value mono">${snapshot.processingTimeMs.toFixed(1)} (${snapshot.p95ProcessingTimeMs.toFixed(1)}) ms | Δt: ${snapshot.frameIntervalMs.toFixed(1)} (${snapshot.p95FrameIntervalMs.toFixed(1)}) ms</span>
          <span class="tele-label">Dropped (busy): ${snapshot.droppedFrames}</span>
        </div>
        <div class="tele-card">
          <span class="tele-label">7. RE-ID TIME</span>
          <span class="tele-value mono">${state.reIdMs !== null ? `${state.reIdMs} ms` : "—"}</span>
        </div>
        <div class="tele-card">
          <span class="tele-label">8. VELOCITY X</span>
          <span class="tele-value mono">${state.vx.toFixed(3)} /s</span>
        </div>
        <div class="tele-card">
          <span class="tele-label">9. VELOCITY Y</span>
          <span class="tele-value mono">${state.vy.toFixed(3)} /s</span>
        </div>
        <div class="tele-card">
          <span class="tele-label">10. NORMALIZED POS</span>
          <span class="tele-value mono">(${state.x.toFixed(3)}, ${state.y.toFixed(3)})</span>
        </div>
        <div class="tele-card">
          <span class="tele-label">11. OBJECT ID (ACTIVE VIEW)</span>
          <span class="tele-value mono">${state.objectId ?? "—"}${state.activeViewId ? ` [${state.activeViewId}]` : ""}</span>
        </div>
        <div class="tele-card">
          <span class="tele-label">12. OBJECT AGE</span>
          <span class="tele-value mono">${(state.ageMs / 1000).toFixed(1)} s</span>
        </div>
        <div class="tele-card">
          <span class="tele-label">13. DOMINANT COLOR</span>
          <span class="tele-value color-row">
            <span class="swatch" style="background:${colorSwatch}"></span>
            <span class="mono">${color ? `H:${color.dominantHue}° S:${color.dominantSaturation}` : "—"}</span>
          </span>
        </div>
        <div class="tele-card">
          <span class="tele-label">14. RUNTIME BACKEND</span>
          <span class="tele-value mono">${snapshot.runtimeDetails.activeExecution}</span>
          <span class="tele-label">Supported: ${snapshot.runtimeDetails.supported.join(", ")} | Init: ${snapshot.runtimeDetails.initialized.join(", ")}</span>
        </div>
      </div>

      <div class="safety-banner ${snapshot.profileUpdateAllowed ? "allowed" : "blocked"}">
        <strong>Online Profile Update:</strong>
        ${snapshot.profileUpdateAllowed ? "ALLOWED (High confidence & quality)" : snapshot.profileUpdateBlockReason ?? "BLOCKED"}
      </div>

      <div class="enrollment-status-box">
        <div><strong>Enrollment Phase:</strong> <span class="mono">${enrollment.phase}</span></div>
        <div><strong>Guidance:</strong> ${enrollment.message}</div>
        ${enrollment.retryGuidance ? `<div class="retry-note">Retry hint: ${enrollment.retryGuidance}</div>` : ""}
      </div>
    `;
  }
}
