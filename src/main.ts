import "./style.css";
import {
  type EnrollmentZonePreset,
  type ResolutionPreset,
  type TrackingComparisonMode,
} from "./core/TrackingConfig.ts";
import { TrackingEngine } from "./core/TrackingEngine.ts";
import type { TelemetrySnapshot } from "./core/TrackingState.ts";
import { CameraPreview } from "./debug/CameraPreview.ts";
import { TelemetryPanel } from "./debug/TelemetryPanel.ts";
import {
  createTenTestScenarios,
  type ManualTestScenario,
} from "./debug/TestScenarios.ts";
import { AvatarEngine } from "./avatar/AvatarEngine.ts";
import { createStandardMotionDetectorFactories } from "./events/index.ts";
import { EventMonitorStore } from "./events/EventMonitorStore.ts";
import { GuidedTestRunner } from "./events/GuidedTestRunner.ts";
import {
  applyCalibrationMarkersAtIndex,
  MotionDiagnosticRecorder,
} from "./events/MotionDiagnosticRecorder.ts";
import { MovementEventDispatcher } from "./events/MovementEventDispatcher.ts";
import { MovementEventPipeline } from "./events/MovementEventPipeline.ts";
import { HumanVisionController } from "./human/HumanVisionController.ts";
import {
  formatBenchmarkReport,
  MotionBenchmarkRecorder,
} from "./human/MotionBenchmark.ts";
import type { MotionFilterProfileName } from "./human/MotionProfiles.ts";

const engine = new TrackingEngine();
void engine.initializeRuntime();

const videoEl = document.getElementById("camera-video") as HTMLVideoElement;
const previewCanvas = document.getElementById("preview-canvas") as HTMLCanvasElement;
const avatarCanvas = document.getElementById("avatar-canvas") as HTMLCanvasElement;
const avatarWrap = document.getElementById("avatar-wrap") as HTMLElement;
const telemetryRoot = document.getElementById("telemetry-root") as HTMLElement;
const scenariosRoot = document.getElementById("scenarios-root") as HTMLElement;

const preview = new CameraPreview(previewCanvas);
const telemetryPanel = new TelemetryPanel(telemetryRoot);
const humanVision = new HumanVisionController(previewCanvas);
const avatarEngine = new AvatarEngine(avatarCanvas);
humanVision.setAvatarRenderTimeGetter(() => avatarEngine.getLastRenderTimeMs());
void humanVision.initializeModel();

const diagnosticRecorder = new MotionDiagnosticRecorder(20000, 10000);
const eventDispatcher = new MovementEventDispatcher();
const eventPipeline = new MovementEventPipeline(
  eventDispatcher,
  createStandardMotionDetectorFactories(),
  undefined,
  (err, action) => {
    showRuntimeLoopError(
      `Detector error (${action}): ${err instanceof Error ? err.message : String(err)}`
    );
  },
  (entry) => {
    diagnosticRecorder.recordDiagnostic(entry);
  }
);
const eventMonitorStore = new EventMonitorStore(50);
const guidedTestRunner = new GuidedTestRunner();
diagnosticRecorder.setContextProvider(() =>
  guidedTestRunner.getDiagnosticContext(performance.now())
);
let guidedTicker: number | null = null;
let replayTimer: number | null = null;
let monitorDirty = true;
let lastRenderedTrackingStatus: string | null = null;
let lastCalibrationUiKey: string | null = null;
let calibrationCountdownTimer: number | null = null;
let lastRenderedDiagCount = -1;

eventDispatcher.subscribe((evt) => {
  eventMonitorStore.record(evt);
  diagnosticRecorder.recordEvent(evt);
  if (guidedTestRunner.recordEvent(evt, performance.now())) {
    renderGuidedTestUi();
  }
  monitorDirty = true;
});

// Avatar and MovementEventPipeline consume ONLY MotionOutputAPI (ContinuousMotionState)
humanVision.getMotionEngine().subscribe((motionState) => {
  if (activeVisionMode === "human-pose") {
    try {
      avatarEngine.update(motionState);
    } catch (err) {
      showRuntimeLoopError(
        `Avatar error: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    try {
      eventPipeline.process(motionState);
    } catch (err) {
      showRuntimeLoopError(
        `Event pipeline error: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    syncCalibrationBadge();
    renderEventMonitor(motionState.trackingStatus);
    if (diagnosticRecorder.isRecording()) {
      syncRecordingUi();
    }
  }
});

type VisionMode = "human-pose" | "object-tracking";
let activeVisionMode: VisionMode = "human-pose";
let simulationActive = false;
let latestSnapshot: TelemetrySnapshot = engine.getTelemetry();
const scenarios: ManualTestScenario[] = createTenTestScenarios();

// Subscribe to engine telemetry updates (Object Tracking mode only)
engine.subscribe((snapshot) => {
  latestSnapshot = snapshot;
  telemetryPanel.update(snapshot);
  if (activeVisionMode === "object-tracking") {
    preview.render(snapshot, videoEl, simulationActive);
  }
});

// Controls
const btnStart = document.getElementById("btn-start-cam") as HTMLButtonElement;
const btnStop = document.getElementById("btn-stop-cam") as HTMLButtonElement;
const btnReEnroll = document.getElementById("btn-re-enroll") as HTMLButtonElement;
const btnSimToggle = document.getElementById("btn-sim-toggle") as HTMLButtonElement;
const setVisionMode = document.getElementById("set-vision-mode") as HTMLSelectElement;
const setMotionProfile = document.getElementById("set-motion-profile") as HTMLSelectElement;
const btnBenchmark = document.getElementById("btn-benchmark") as HTMLButtonElement;
const btnCalibrate = document.getElementById("btn-calibrate") as HTMLButtonElement;
const calibStatusBadge = document.getElementById("calibration-status-badge") as HTMLElement;
const loopErrorText = document.getElementById("loop-error-text") as HTMLElement;
const cameraStatusText = document.getElementById("camera-status-text") as HTMLElement;
const poseTelemetryText = document.getElementById("pose-telemetry-text") as HTMLElement;
const qualityTelemetryText = document.getElementById("quality-telemetry-text") as HTMLElement;
const benchmarkResultText = document.getElementById("benchmark-result-text") as HTMLElement;
const eventMonitorPanel = document.getElementById("event-monitor-panel") as HTMLElement;
const legacyTelemetryWrap = document.getElementById("legacy-telemetry-wrap") as HTMLElement;
const eventTrackingStatus = document.getElementById("event-tracking-status") as HTMLElement;
const eventActivePills = document.getElementById("event-active-pills") as HTMLElement;
const eventLogRoot = document.getElementById("event-log-root") as HTMLElement;
const btnClearEvents = document.getElementById("btn-clear-events") as HTMLButtonElement;
const guidedStepBadge = document.getElementById("guided-step-badge") as HTMLElement;
const btnGuidedStart = document.getElementById("btn-guided-start") as HTMLButtonElement;
const btnGuidedNext = document.getElementById("btn-guided-next") as HTMLButtonElement;
const btnGuidedCancel = document.getElementById("btn-guided-cancel") as HTMLButtonElement;
const guidedInstruction = document.getElementById("guided-instruction") as HTMLElement;
const guidedHint = document.getElementById("guided-hint") as HTMLElement;
const guidedCounter = document.getElementById("guided-counter") as HTMLElement;
const guidedFeedback = document.getElementById("guided-feedback") as HTMLElement;
const guidedReportWrap = document.getElementById("guided-report-wrap") as HTMLElement;
const guidedReportPre = document.getElementById("guided-report-pre") as HTMLElement;
const btnGuidedCopy = document.getElementById("btn-guided-copy") as HTMLButtonElement;
const btnRecToggle = document.getElementById("btn-rec-toggle") as HTMLButtonElement;
const btnRecDownload = document.getElementById("btn-rec-download") as HTMLButtonElement;
const btnRecReplay = document.getElementById("btn-rec-replay") as HTMLButtonElement;
const inputRecFile = document.getElementById("input-rec-file") as HTMLInputElement;
const recStatusText = document.getElementById("rec-status-text") as HTMLElement;
const diagLogRoot = document.getElementById("diag-log-root") as HTMLElement;

function stopReplay(): void {
  if (replayTimer !== null) {
    window.clearTimeout(replayTimer);
    replayTimer = null;
  }
}

function syncRecordingUi(extraLabel?: string): void {
  const frameCount = diagnosticRecorder.getFrameCount();
  const diagCount = diagnosticRecorder.getDiagnostics().length;
  btnRecToggle.textContent = diagnosticRecorder.isRecording()
    ? "Kaydı Durdur"
    : "Kayıt Başlat";
  btnRecDownload.disabled = frameCount === 0;
  if (extraLabel) {
    recStatusText.textContent = extraLabel;
    recStatusText.style.color = "";
  } else if (diagnosticRecorder.isFrameLimitExceeded()) {
    recStatusText.textContent = `⚠ Kayıt sınırı doldu (${diagnosticRecorder.getMaxFrames()} kare — ${diagnosticRecorder.getDroppedRecordedFrames()} yeni kare atlandı)`;
    recStatusText.style.color = "#fde047";
  } else {
    recStatusText.textContent = `Kayıt: ${frameCount} kare • ${diagCount} teşhis${diagnosticRecorder.isRecording() ? " (kayıtta)" : ""}`;
    recStatusText.style.color = "";
  }

  if (diagCount !== lastRenderedDiagCount) {
    lastRenderedDiagCount = diagCount;
    const recentDiags = diagnosticRecorder.getDiagnostics().slice(-40).reverse();
    if (recentDiags.length === 0) {
      diagLogRoot.innerHTML = `<span class="subtitle">Henüz teşhis kaydı yok (Kayıt veya Rehberli Ön Test başlatın).</span>`;
    } else {
      diagLogRoot.innerHTML = recentDiags
        .map((d) => {
          const metrics: string[] = [];
          if (d.signedDx !== undefined) metrics.push(`dx:${d.signedDx.toFixed(2)}`);
          if (d.signedVx !== undefined) metrics.push(`vx:${d.signedVx.toFixed(2)}`);
          if (d.scaleRatio !== undefined) metrics.push(`sRatio:${d.scaleRatio.toFixed(2)}`);
          if (d.hipDropNorm !== undefined) metrics.push(`hipD:${d.hipDropNorm.toFixed(2)}`);
          if (d.heightAboveShoulderNorm !== undefined) {
            metrics.push(`handH:${d.heightAboveShoulderNorm.toFixed(2)}`);
          }
          if (d.reachDxCenterNorm !== undefined) {
            metrics.push(`rDx:${d.reachDxCenterNorm.toFixed(2)}`);
          }
          const stage = d.testStage ? `${d.testStage}/${d.testSubphase ?? ""}` : "free";
          const reason = d.rejectionReason ?? d.decision;
          const cls =
            d.decision === "started"
              ? "event-phase-started"
              : "event-phase-ended";
          return `<div class="event-log-row"><span class="${cls}">${d.action} [${stage}] → ${reason}</span><span>${metrics.join(" ")} | t:${d.timestamp.toFixed(0)}ms</span></div>`;
        })
        .join("");
    }
  }
}

btnRecToggle.addEventListener("click", () => {
  if (diagnosticRecorder.isRecording()) {
    diagnosticRecorder.stop();
  } else {
    const cam = humanVision.getCameraManager().getStatus();
    const res = cam.active ? `${cam.width}×${cam.height}` : setRes.value.replace("x", "×");
    diagnosticRecorder.start(humanVision.getMotionProfile(), res);
  }
  syncRecordingUi();
});

btnRecDownload.addEventListener("click", () => {
  const report =
    guidedTestRunner.getStage() === "completed"
      ? guidedTestRunner.buildReportMarkdown()
      : undefined;
  const bundle = diagnosticRecorder.buildBundle(report);
  const blob = new Blob([JSON.stringify(bundle, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `hareketlioyun-trace-${Date.now()}.json`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
});

btnRecReplay.addEventListener("click", () => {
  inputRecFile.value = "";
  inputRecFile.click();
});

inputRecFile.addEventListener("change", async () => {
  const file = inputRecFile.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const bundle = MotionDiagnosticRecorder.parseBundle(text);
    if (bundle.frames.length === 0) {
      alert("Kayıt dosyasında kare (frames) bulunamadı.");
      return;
    }

    stopReplay();
    stopCalibrationCountdown();
    stopGuidedTest(true);
    humanVision.stop();
    engine.stopCamera();

    humanVision.setMotionProfile(bundle.profile);
    setMotionProfile.value = bundle.profile;
    humanVision.getMotionEngine().reset();
    avatarEngine.reset();
    eventPipeline.reset();
    eventMonitorStore.clearAll();
    monitorDirty = true;
    diagnosticRecorder.start(bundle.profile, bundle.resolution);
    syncCalibrationBadge();

    let idx = 0;
    const playNext = () => {
      if (idx >= bundle.frames.length) {
        applyCalibrationMarkersAtIndex(
          bundle.calibrationMarkers,
          bundle.frames.length,
          eventPipeline
        );
        syncCalibrationBadge();
        diagnosticRecorder.stop();
        syncRecordingUi(
          `Tekrar oynatma bitti (${bundle.frames.length} kare, ${diagnosticRecorder.getDiagnostics().length} teşhis)`
        );
        return;
      }
      applyCalibrationMarkersAtIndex(
        bundle.calibrationMarkers,
        idx,
        eventPipeline
      );
      syncCalibrationBadge();
      const frame = bundle.frames[idx]!;
      diagnosticRecorder.recordPoseFrame(frame);
      humanVision.getMotionEngine().processPoseFrame(frame);
      idx += 1;
      syncRecordingUi(`Oynatılıyor: ${idx}/${bundle.frames.length} kare`);

      const nextFrame = bundle.frames[idx];
      const delayMs = nextFrame
        ? Math.max(10, Math.min(80, nextFrame.timestamp - frame.timestamp))
        : 16;
      replayTimer = window.setTimeout(playNext, delayMs);
    };
    playNext();
  } catch (err) {
    alert(
      `Kayıt oynatılamadı: ${err instanceof Error ? err.message : String(err)}`
    );
  }
});

function stopGuidedTest(cancelState = true): void {
  if (guidedTicker !== null) {
    window.clearInterval(guidedTicker);
    guidedTicker = null;
  }
  if (cancelState) {
    guidedTestRunner.cancel();
  }
  renderGuidedTestUi();
}

function renderGuidedTestUi(): void {
  const view = guidedTestRunner.getView(performance.now());
  const running = guidedTestRunner.isRunning();
  const completed = view.stage === "completed";

  btnGuidedStart.hidden = running;
  btnGuidedStart.textContent = completed
    ? "Testi Yeniden Başlat"
    : "Rehberli Testi Başlat (1280×720)";
  btnGuidedNext.hidden = !running;
  btnGuidedCancel.hidden = !running;

  guidedInstruction.textContent = view.instruction;
  guidedHint.textContent = view.hint;

  if (view.stage === "idle") {
    guidedStepBadge.textContent = "Hazır";
    guidedStepBadge.className = "calib-badge calib-waiting";
    guidedCounter.hidden = true;
    guidedFeedback.hidden = true;
    guidedReportWrap.hidden = true;
    return;
  }

  if (completed) {
    guidedStepBadge.textContent = "Tamamlandı (8/8)";
    guidedStepBadge.className = "calib-badge calib-ready";
    guidedCounter.hidden = true;
    guidedFeedback.hidden = false;
    guidedFeedback.textContent = view.lastFeedback ?? "Rapor hazır.";
    guidedFeedback.className = "guided-feedback ok";
    guidedReportWrap.hidden = false;
    guidedReportPre.textContent = view.reportMarkdown;
    return;
  }

  guidedReportWrap.hidden = true;
  guidedStepBadge.textContent =
    view.stepNumber === 0 ? "Hazırlık" : `Adım ${view.stepNumber}/${view.totalSteps}`;
  guidedStepBadge.className = "calib-badge calib-waiting";
  btnGuidedNext.textContent =
    view.stage === "calibration"
      ? "Kalibrasyonu Bitir"
      : view.stage === "natural"
        ? "Testi Bitir ve Raporla"
        : "Sonraki Adım";

  guidedCounter.hidden = false;
  if (view.targetCount > 0) {
    guidedCounter.textContent = `Algılanan: ${view.detectedCount} (hedef: ${view.targetCount}) • ${view.elapsedSec}s`;
  } else {
    guidedCounter.textContent =
      view.remainingSec > 0 ? `${view.remainingSec}s` : "Süre doldu (Sonraki'ye basın)";
  }

  if (view.lastFeedback) {
    guidedFeedback.hidden = false;
    guidedFeedback.textContent = view.lastFeedback;
    guidedFeedback.className = `guided-feedback ${view.lastFeedbackKind}`;
  } else {
    guidedFeedback.hidden = true;
  }
}

btnGuidedStart.addEventListener("click", async () => {
  if (activeVisionMode !== "human-pose") {
    setVisionMode.value = "human-pose";
    setVisionMode.dispatchEvent(new Event("change"));
  }
  stopCalibrationCountdown();
  stopGuidedTest(false);

  // Switch to 1280x720 and start camera automatically if inactive or at another resolution
  const camStatus = humanVision.getCameraManager().getStatus();
  if (!camStatus.active || camStatus.width !== 1280 || camStatus.height !== 720) {
    setRes.value = "1280x720";
    engine.updateConfig({ cameraResolution: "1280x720" });
    engine.stopCamera();
    const started = await humanVision.start(videoEl, "1280x720");
    if (!started.active) {
      alert(`Kamera açılamadı: ${started.errorMessage ?? "izin reddedildi"}`);
      return;
    }
  }

  eventMonitorStore.clearAll();
  monitorDirty = true;
  const now = performance.now();
  const activeCam = humanVision.getCameraManager().getStatus();
  diagnosticRecorder.start(
    humanVision.getMotionProfile(),
    activeCam.active ? `${activeCam.width}×${activeCam.height}` : "1280×720"
  );
  guidedTestRunner.start(now);
  beginTrackedManualCalibration(6, "player-1", now);
  syncCalibrationBadge();
  syncRecordingUi();
  renderEventMonitor(humanVision.getMotionState().trackingStatus);
  renderGuidedTestUi();

  guidedTicker = window.setInterval(() => {
    const t = performance.now();
    const snap = eventPipeline.getPostureCalibrationSnapshot("player-1");
    const res = guidedTestRunner.tick(t, snap.status);
    if (res.calibrationCountdownTick !== undefined) {
      eventPipeline.tickManualCalibration(res.calibrationCountdownTick, "player-1");
      syncCalibrationBadge();
    } else if (res.calibrationCountdownCompleted) {
      completeTrackedManualCalibration("player-1", t);
      syncCalibrationBadge();
    }
    if (res.stageChanged) {
      syncCalibrationBadge();
    }
    renderGuidedTestUi();
    syncRecordingUi();
    if (!guidedTestRunner.isRunning()) {
      diagnosticRecorder.stop();
      syncRecordingUi();
      if (guidedTicker !== null) {
        window.clearInterval(guidedTicker);
        guidedTicker = null;
      }
    }
  }, 250);
});

btnGuidedNext.addEventListener("click", () => {
  if (guidedTestRunner.getStage() === "calibration") {
    completeTrackedManualCalibration("player-1");
    syncCalibrationBadge();
  }
  guidedTestRunner.skipStep(performance.now());
  renderGuidedTestUi();
  if (!guidedTestRunner.isRunning() && guidedTicker !== null) {
    diagnosticRecorder.stop();
    syncRecordingUi();
    window.clearInterval(guidedTicker);
    guidedTicker = null;
  }
});

btnGuidedCancel.addEventListener("click", () => {
  diagnosticRecorder.stop();
  syncRecordingUi();
  stopCalibrationCountdown();
  stopGuidedTest(true);
});

btnGuidedCopy.addEventListener("click", async () => {
  const md = guidedTestRunner.buildReportMarkdown();
  try {
    await navigator.clipboard.writeText(md);
    btnGuidedCopy.textContent = "Kopyalandı ✓";
    window.setTimeout(() => {
      btnGuidedCopy.textContent = "Raporu Kopyala";
    }, 1500);
  } catch {
    btnGuidedCopy.textContent = "Seçip Kopyalayın (Ctrl/Cmd+C)";
  }
});

renderGuidedTestUi();
syncRecordingUi();

function renderEventMonitor(trackingStatus: string): void {
  if (!monitorDirty && trackingStatus === lastRenderedTrackingStatus) {
    return;
  }
  monitorDirty = false;
  lastRenderedTrackingStatus = trackingStatus;

  const active = eventMonitorStore.getActiveActions();
  const activeSummary =
    active.length > 0
      ? active
          .map((a) => `${a.action}${a.side ? `(${a.side})` : ""}`)
          .join(", ")
      : "None";
  eventTrackingStatus.textContent = `Tracking: ${trackingStatus.toUpperCase()} • Active Actions: ${activeSummary}`;

  eventActivePills.innerHTML = active
    .map(
      (a) =>
        `<span class="event-pill">${a.action}${a.side ? ` · ${a.side}` : ""} · ${Math.round(a.confidence * 100)}%</span>`
    )
    .join("");

  const recent = eventMonitorStore.getRecentEvents();
  if (recent.length === 0) {
    eventLogRoot.innerHTML = `<span class="subtitle">No motion events recorded yet.</span>`;
    return;
  }
  eventLogRoot.innerHTML = recent
    .map((e) => {
      const reason = e.endReason ? ` (${e.endReason})` : "";
      const side = e.side ? ` [${e.side}]` : "";
      const cls =
        e.phase === "started" ? "event-phase-started" : "event-phase-ended";
      return `<div class="event-log-row"><span class="${cls}">${e.action}${side} → ${e.phase.toUpperCase()}${reason}</span><span>conf:${Math.round(e.confidence * 100)}% | t:${e.timestamp.toFixed(0)}ms</span></div>`;
    })
    .join("");
}

function showRuntimeLoopError(message: string | null): void {
  if (message) {
    guidedTestRunner.updateTelemetry({ loopError: message });
  }
  if (!message) {
    loopErrorText.textContent = "";
    loopErrorText.hidden = true;
    return;
  }
  loopErrorText.textContent = message;
  loopErrorText.hidden = false;
}

humanVision.subscribeLoopError((message) => {
  showRuntimeLoopError(message);
});

function beginTrackedManualCalibration(
  seconds: number,
  playerId = "player-1",
  timestamp = performance.now()
): void {
  eventPipeline.beginManualCalibration(seconds, playerId, timestamp);
  diagnosticRecorder.recordCalibrationMarker({
    type: "begin",
    countdownSeconds: seconds,
    playerId,
    timestamp,
  });
}

function completeTrackedManualCalibration(
  playerId = "player-1",
  timestamp = performance.now()
): void {
  eventPipeline.completeManualCalibration(playerId);
  diagnosticRecorder.recordCalibrationMarker({
    type: "complete",
    playerId,
    timestamp,
  });
}

function cancelTrackedManualCalibration(
  playerId = "player-1",
  timestamp = performance.now()
): void {
  eventPipeline.cancelManualCalibration(playerId);
  diagnosticRecorder.recordCalibrationMarker({
    type: "cancel",
    playerId,
    timestamp,
  });
}

function syncCalibrationBadge(): void {
  const snap = eventPipeline.getPostureCalibrationSnapshot("player-1");
  const key = `${snap.status}:${snap.countdownSeconds}`;
  if (key === lastCalibrationUiKey) return;
  lastCalibrationUiKey = key;

  if (snap.status === "counting-down") {
    calibStatusBadge.textContent = `Duruş: Bekliyor (${snap.countdownSeconds}s)`;
    calibStatusBadge.className = "calib-badge calib-waiting";
    btnCalibrate.textContent = `Kalibre et (${snap.countdownSeconds})`;
  } else if (snap.status === "calibrated") {
    calibStatusBadge.textContent = "Duruş: Kalibre";
    calibStatusBadge.className = "calib-badge calib-ready";
    btnCalibrate.textContent = "Kalibre et";
  } else if (snap.status === "calibrated-upper-only") {
    calibStatusBadge.textContent = "Kalibre (yalnız üst gövde)";
    calibStatusBadge.className = "calib-badge calib-waiting";
    btnCalibrate.textContent = "Kalibre et";
  } else {
    calibStatusBadge.textContent = "Duruş: Bekliyor";
    calibStatusBadge.className = "calib-badge calib-waiting";
    btnCalibrate.textContent = "Kalibre et";
  }
}

function stopCalibrationCountdown(): void {
  if (calibrationCountdownTimer !== null) {
    window.clearInterval(calibrationCountdownTimer);
    calibrationCountdownTimer = null;
  }
  cancelTrackedManualCalibration("player-1");
  syncCalibrationBadge();
}

function resetEventsAndMonitor(statusLabel = "IDLE"): void {
  stopCalibrationCountdown();
  if (guidedTestRunner.isRunning()) {
    stopGuidedTest(true);
  }
  eventPipeline.reset();
  eventMonitorStore.clearActive();
  monitorDirty = true;
  syncCalibrationBadge();
  renderEventMonitor(statusLabel);
}

btnCalibrate.addEventListener("click", () => {
  stopCalibrationCountdown();
  let remaining = 3;
  beginTrackedManualCalibration(remaining, "player-1", performance.now());
  syncCalibrationBadge();

  calibrationCountdownTimer = window.setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      if (calibrationCountdownTimer !== null) {
        window.clearInterval(calibrationCountdownTimer);
        calibrationCountdownTimer = null;
      }
      completeTrackedManualCalibration("player-1");
      syncCalibrationBadge();
      return;
    }
    eventPipeline.tickManualCalibration(remaining, "player-1");
    syncCalibrationBadge();
  }, 1000);
});

btnClearEvents.addEventListener("click", () => {
  eventMonitorStore.clearAll();
  monitorDirty = true;
  renderEventMonitor(humanVision.getMotionState().trackingStatus);
});

const benchmarkRecorder = new MotionBenchmarkRecorder();

const formatCameraStatus = (status: ReturnType<typeof engine.getCameraStatus>) => {
  if (status.active) {
    return `Camera: ${status.deviceLabel ?? "Built-in Camera"} (${status.width}×${status.height}) • Framing: ${status.framingMode} • Permission: ${status.permissionState}`;
  }
  if (status.connectionState === "connecting") {
    return "Camera: Connecting...";
  }
  if (status.errorMessage) {
    return `Camera (${status.connectionState}): ${status.errorMessage}`;
  }
  return `Camera: ${status.connectionState} • Permission: ${status.permissionState}`;
};

engine.subscribeCameraStatus((status) => {
  if (activeVisionMode === "object-tracking") {
    cameraStatusText.textContent = formatCameraStatus(status);
  }
});

humanVision.getCameraManager().subscribeStatus((status) => {
  if (activeVisionMode === "human-pose") {
    cameraStatusText.textContent = formatCameraStatus(status);
    if (status.active) {
      guidedTestRunner.updateTelemetry({
        resolution: `${status.width}×${status.height}`,
      });
    } else {
      avatarEngine.reset();
      resetEventsAndMonitor(
        status.connectionState === "disconnected" ? "DISCONNECTED" : "IDLE"
      );
    }
  }
});

humanVision.subscribe((tele, frame, motion, quality) => {
  if (tele.errorMessage) {
    poseTelemetryText.textContent = `Pose Error: ${tele.errorMessage}`;
    qualityTelemetryText.textContent = "Pipeline (capture→render-submit): —";
    return;
  }
  if (frame) {
    diagnosticRecorder.recordPoseFrame(frame);
  }
  if (
    guidedTestRunner.isRunning() &&
    humanVision.getCameraManager().getStatus().active
  ) {
    guidedTestRunner.updateTelemetry({
      fps: tele.fps > 0 ? tele.fps : undefined,
      pipelineP95Ms:
        quality.p95PipelineLatencyMs > 0
          ? quality.p95PipelineLatencyMs
          : undefined,
      loopError: humanVision.getLastLoopError(),
    });
  }
  const modelText = tele.modelReady ? tele.backend : "loading PoseLandmarker...";
  const lostText = tele.lostDurationMs !== null ? ` • Lost: ${tele.lostDurationMs}ms` : "";
  const centerText = motion.bodyCenter
    ? ` • Center: (${motion.bodyCenter.x.toFixed(2)}, ${motion.bodyCenter.y.toFixed(2)})`
    : "";
  const profileLabel = humanVision.getMotionProfile().toUpperCase();
  poseTelemetryText.textContent = `Profile: ${profileLabel} • Pose: ${motion.trackingStatus.toUpperCase()} • Valid Joints: ${motion.validJointCount}/33 • Vis: ${Math.round(tele.averageVisibility * 100)}% • FPS: ${tele.fps}${centerText}${lostText} • ${modelText}`;

  const lostInfo =
    quality.activeLostDurationMs !== null
      ? `Lost: ${quality.activeLostDurationMs}ms`
      : quality.totalLostDurationMs !== null
        ? `LostTotal: ${quality.totalLostDurationMs}ms | ReacqLock: ${quality.reacquireLockMs ?? "—"}ms`
        : "LostTotal: — | ReacqLock: —";
  qualityTelemetryText.textContent = `Pipeline (capture→render-submit): ${quality.pipelineLatencyMs.toFixed(1)}ms (P50: ${quality.p50PipelineLatencyMs.toFixed(1)}ms, P95: ${quality.p95PipelineLatencyMs.toFixed(1)}ms) • Queue: ${quality.queueDelayMs.toFixed(1)}ms • Pose: ${quality.poseProcessingMs.toFixed(1)}ms (P50: ${quality.p50PoseMs.toFixed(1)}, P95: ${quality.p95PoseMs.toFixed(1)}) • Motion: ${quality.motionProcessingMs.toFixed(2)}ms • Avatar: ${quality.avatarProcessingMs.toFixed(2)}ms • Stat 2nd-Diff: ${quality.stationaryJitterMilli.toFixed(2)}‰ (P95: ${quality.p95JitterMilli.toFixed(2)}‰) • ${lostInfo} • Cam/Proc/Skip: ${quality.cameraProducedFrames}/${quality.processedFrames}/${quality.cameraSkippedFrames} (InFlightDrop: ${tele.droppedFrames})`;

  if (benchmarkRecorder.isRunning()) {
    const now = performance.now();
    const pct = Math.round(benchmarkRecorder.getProgress(now) * 100);
    btnBenchmark.textContent = `Recording... ${pct}%`;
    const report = benchmarkRecorder.record(now, tele.fps, quality);
    if (report) {
      btnBenchmark.textContent = "Run 10s Benchmark";
      benchmarkResultText.textContent = `Benchmark Result → ${formatBenchmarkReport(report)}`;
    }
  }
});

const syncModeUi = () => {
  const isHuman = activeVisionMode === "human-pose";
  btnReEnroll.hidden = isHuman;
  btnSimToggle.hidden = isHuman;
  setMotionProfile.hidden = !isHuman;
  btnBenchmark.hidden = !isHuman;
  btnCalibrate.hidden = !isHuman;
  calibStatusBadge.hidden = !isHuman;
  poseTelemetryText.hidden = !isHuman;
  qualityTelemetryText.hidden = !isHuman;
  benchmarkResultText.hidden = !isHuman;
  avatarWrap.hidden = !isHuman;
  eventMonitorPanel.hidden = !isHuman;
  legacyTelemetryWrap.hidden = isHuman;
  if (isHuman) {
    humanVision.renderIdle();
    avatarEngine.renderIdle();
    syncCalibrationBadge();
    renderEventMonitor("IDLE");
  } else {
    showRuntimeLoopError(null);
    preview.render(engine.getTelemetry(), videoEl, simulationActive);
  }
};
syncModeUi();

setMotionProfile.addEventListener("change", () => {
  humanVision.setMotionProfile(setMotionProfile.value as MotionFilterProfileName);
});

btnBenchmark.addEventListener("click", () => {
  if (benchmarkRecorder.isRunning()) {
    benchmarkRecorder.cancel();
    btnBenchmark.textContent = "Run 10s Benchmark";
    return;
  }
  const summary = humanVision.getQualitySummary();
  benchmarkRecorder.start(
    humanVision.getMotionProfile(),
    performance.now(),
    summary.droppedFrames,
    10000
  );
  benchmarkResultText.textContent = `Recording ${humanVision.getMotionProfile().toUpperCase()} benchmark for 10s (stand still, then kick/jump)...`;
  btnBenchmark.textContent = "Recording... 0%";
});

setVisionMode.addEventListener("change", () => {
  const nextMode = setVisionMode.value as VisionMode;
  if (nextMode === activeVisionMode) return;
  simulationActive = false;
  btnSimToggle.textContent = "Simulation: OFF";
  preview.clearTrail();
  humanVision.stop();
  avatarEngine.reset();
  resetEventsAndMonitor("IDLE");
  engine.stopCamera();
  activeVisionMode = nextMode;
  syncModeUi();
});

const cleanupOnExit = () => {
  stopReplay();
  diagnosticRecorder.stop();
  resetEventsAndMonitor("IDLE");
  humanVision.dispose();
  engine.dispose();
};
window.addEventListener("pagehide", cleanupOnExit);
window.addEventListener("beforeunload", cleanupOnExit);

btnStart.addEventListener("click", async () => {
  simulationActive = false;
  btnSimToggle.textContent = "Simulation: OFF";
  preview.clearTrail();
  if (activeVisionMode === "human-pose") {
    engine.stopCamera();
    const status = await humanVision.start(videoEl, engine.getConfig().cameraResolution);
    if (!status.active && status.errorMessage) {
      alert(`Camera unavailable: ${status.errorMessage}`);
    }
  } else {
    humanVision.stop();
    const status = await engine.startCamera(videoEl);
    if (!status.active && status.errorMessage) {
      alert(`Camera unavailable: ${status.errorMessage}\nYou can use Simulation mode instead.`);
    }
  }
});

btnStop.addEventListener("click", () => {
  simulationActive = false;
  btnSimToggle.textContent = "Simulation: OFF";
  preview.clearTrail();
  humanVision.stop();
  avatarEngine.reset();
  resetEventsAndMonitor("IDLE");
  engine.stopCamera();
});

btnReEnroll.addEventListener("click", () => {
  preview.clearTrail();
  engine.resetEnrollment();
});

btnSimToggle.addEventListener("click", () => {
  simulationActive = !simulationActive;
  btnSimToggle.textContent = simulationActive ? "Simulation: ON" : "Simulation: OFF";
  preview.clearTrail();
  if (simulationActive) {
    engine.stopCamera();
    engine.stepSimulation(0.5, 0.5, true, performance.now());
  } else {
    engine.resetEnrollment();
  }
});

// Mouse / touch simulation on canvas
function pointerToNorm(e: PointerEvent): { x: number; y: number } {
  const rect = previewCanvas.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))),
    y: Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height))),
  };
}

let pointerDown = false;
previewCanvas.addEventListener("pointerdown", (e) => {
  if (!simulationActive) return;
  pointerDown = true;
  const p = pointerToNorm(e);
  engine.stepSimulation(p.x, p.y, true, performance.now());
});
previewCanvas.addEventListener("pointermove", (e) => {
  if (!simulationActive) return;
  const p = pointerToNorm(e);
  engine.stepSimulation(p.x, p.y, pointerDown || e.buttons > 0 || true, performance.now());
});
previewCanvas.addEventListener("pointerleave", () => {
  if (!simulationActive) return;
  pointerDown = false;
  engine.stepSimulation(0.5, 0.5, false, performance.now());
});

// Settings bindings
const setMode = document.getElementById("set-mode") as HTMLSelectElement;
const setZonePos = document.getElementById("set-zone-pos") as HTMLSelectElement;
const setRes = document.getElementById("set-resolution") as HTMLSelectElement;
const setLabel = document.getElementById("set-label") as HTMLInputElement;
const setDetSens = document.getElementById("set-det-sens") as HTMLInputElement;
const setTrkSens = document.getElementById("set-trk-sens") as HTMLInputElement;
const setZoneSize = document.getElementById("set-zone-size") as HTMLInputElement;
const setDuration = document.getElementById("set-duration") as HTMLInputElement;

setMode.addEventListener("change", () => {
  engine.updateConfig({ comparisonMode: setMode.value as TrackingComparisonMode });
});
setZonePos.addEventListener("change", () => {
  engine.updateConfig({ enrollmentZonePreset: setZonePos.value as EnrollmentZonePreset });
});
setRes.addEventListener("change", () => {
  engine.updateConfig({ cameraResolution: setRes.value as ResolutionPreset });
});
setLabel.addEventListener("input", () => {
  engine.updateConfig({ objectLabel: setLabel.value || "Enrolled Object" });
});
setDetSens.addEventListener("input", () => {
  const v = Number(setDetSens.value);
  (document.getElementById("val-det") as HTMLElement).textContent = v.toFixed(2);
  engine.updateConfig({ detectionSensitivity: v });
});
setTrkSens.addEventListener("input", () => {
  const v = Number(setTrkSens.value);
  (document.getElementById("val-trk") as HTMLElement).textContent = v.toFixed(2);
  engine.updateConfig({ trackingSensitivity: v });
});
setZoneSize.addEventListener("input", () => {
  const v = Number(setZoneSize.value);
  (document.getElementById("val-size") as HTMLElement).textContent = v.toFixed(2);
  engine.updateConfig({ enrollmentZoneSize: v });
});
setDuration.addEventListener("input", () => {
  const v = Number(setDuration.value);
  (document.getElementById("val-dur") as HTMLElement).textContent = String(v);
  engine.updateConfig({ samplingDurationMs: v });
});
const setMultiView = document.getElementById("set-multiview") as HTMLInputElement;
setMultiView.addEventListener("change", () => {
  engine.updateConfig({ multiViewEnrollment: setMultiView.checked });
});

function renderScenarios(): void {
  const rows = scenarios
    .map(
      (s) => `
      <tr>
        <td><strong>#${s.id}</strong></td>
        <td><strong>${s.title}</strong><br/><span class="subtitle">${s.expectedBehavior}</span></td>
        <td class="mono">${s.recordedStatus} | C:${s.recordedConfidence} | Q:${s.recordedQuality} | FPS:${s.recordedFps} | ReID:${s.recordedReIdMs}</td>
        <td>
          <button class="btn" data-capture="${s.id}">Capture</button>
        </td>
        <td>
          <select data-status="${s.id}">
            <option value="untested" ${s.status === "untested" ? "selected" : ""}>Untested</option>
            <option value="pass" ${s.status === "pass" ? "selected" : ""}>Pass</option>
            <option value="fail" ${s.status === "fail" ? "selected" : ""}>Fail</option>
          </select>
        </td>
        <td>
          <input type="text" data-notes="${s.id}" value="${s.notes}" placeholder="Observed failures / notes..." />
        </td>
      </tr>
    `
    )
    .join("");

  scenariosRoot.innerHTML = `
    <table class="scenarios-table">
      <thead>
        <tr>
          <th>#</th>
          <th>Scenario &amp; Expected Behavior</th>
          <th>Captured Metrics</th>
          <th>Record</th>
          <th>Result</th>
          <th>Observations</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;

  scenariosRoot.querySelectorAll<HTMLButtonElement>("[data-capture]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = Number(btn.dataset.capture);
      const target = scenarios.find((x) => x.id === id);
      if (!target) return;
      target.recordedStatus = latestSnapshot.state.status;
      target.recordedConfidence = `${Math.round(latestSnapshot.state.confidence * 100)}%`;
      target.recordedQuality = `${Math.round(latestSnapshot.state.trackingQuality * 100)}%`;
      target.recordedFps = String(latestSnapshot.fps);
      target.recordedReIdMs =
        latestSnapshot.state.reIdMs !== null
          ? `${latestSnapshot.state.reIdMs}ms`
          : "-";
      renderScenarios();
    });
  });

  scenariosRoot.querySelectorAll<HTMLSelectElement>("[data-status]").forEach((sel) => {
    sel.addEventListener("change", () => {
      const id = Number(sel.dataset.status);
      const target = scenarios.find((x) => x.id === id);
      if (target) {
        target.status = sel.value as ManualTestScenario["status"];
      }
    });
  });

  scenariosRoot.querySelectorAll<HTMLInputElement>("[data-notes]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const id = Number(inp.dataset.notes);
      const target = scenarios.find((x) => x.id === id);
      if (target) {
        target.notes = inp.value;
      }
    });
  });
}

renderScenarios();
