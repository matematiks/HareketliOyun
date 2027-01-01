import type { MotionActionType, MotionEvent } from "./MotionEventsAPI.ts";
import type { PostureCalibrationStatus } from "./PostureReference.ts";

export type GuidedTestStageId =
  | "idle"
  | "calibration"
  | "HAND_RAISE"
  | "REACH_LEFT"
  | "REACH_RIGHT"
  | "MOVE_LEFT"
  | "MOVE_RIGHT"
  | "CROUCH"
  | "approach"
  | "natural"
  | "completed";

export interface GuidedActionResult {
  action: Exclude<MotionActionType, "JUMP">;
  detected: number;
  target: number;
  durationMs: number;
  falseEvents: Record<string, number>;
  returnMoves: Record<string, number>;
}

export interface GuidedTelemetrySnapshot {
  resolution: string;
  fps: number;
  pipelineP95Ms: number;
  loopError: string | null;
}

export interface GuidedTestView {
  stage: GuidedTestStageId;
  stepNumber: number;
  totalSteps: number;
  title: string;
  instruction: string;
  hint: string;
  remainingSec: number;
  elapsedSec: number;
  detectedCount: number;
  targetCount: number;
  lastFeedback: string | null;
  lastFeedbackKind: "ok" | "warn" | "info";
  calibrationEnoughTime: boolean;
  results: GuidedActionResult[];
  approachEvents: Record<string, number>;
  naturalFalseEvents: Record<string, number>;
  reportMarkdown: string;
}

interface ActionStepSpec {
  action: Exclude<MotionActionType, "JUMP">;
  title: string;
  instruction: string;
  hint: string;
}

const ACTION_STEPS: readonly ActionStepSpec[] = [
  {
    action: "HAND_RAISE",
    title: "Adım 1/8 — EL KALDIRMA (HAND_RAISE)",
    instruction: "Bir elini başının üstüne kaldır, 1 sn tut, indir",
    hint: "Her tekrarda arada kolunu indir",
  },
  {
    action: "REACH_LEFT",
    title: "Adım 2/8 — SOLA UZANMA (REACH_LEFT)",
    instruction: "Ekranın SOL tarafına kolunu tam uzat, geri çek",
    hint: "Yana gövde kaydırmadan kolunu uzat",
  },
  {
    action: "REACH_RIGHT",
    title: "Adım 3/8 — SAĞA UZANMA (REACH_RIGHT)",
    instruction: "Ekranın SAĞ tarafına kolunu tam uzat, geri çek",
    hint: "Yana gövde kaydırmadan kolunu uzat",
  },
  {
    action: "MOVE_LEFT",
    title: "Adım 4/8 — SOLA ADIM (MOVE_LEFT)",
    instruction: "Ekranın SOLUNA 1 adım at, dur, ortaya dön",
    hint: "Ortaya dönüp 1 sn bekledikten sonra tekrarla",
  },
  {
    action: "MOVE_RIGHT",
    title: "Adım 5/8 — SAĞA ADIM (MOVE_RIGHT)",
    instruction: "Ekranın SAĞINA 1 adım at, dur, ortaya dön",
    hint: "Ortaya dönüp 1 sn bekledikten sonra tekrarla",
  },
  {
    action: "CROUCH",
    title: "Adım 6/8 — ÇÖMELME (CROUCH)",
    instruction: "Kalça ve omuzlarla birlikte ÇÖMEL, ayağa kalk",
    hint: "Sadece başını eğme; dizlerini kırarak çömel",
  },
];

const CALIBRATION_COUNTDOWN_SEC = 6;
const CALIBRATION_LOCK_GRACE_MS = 2500;
const ACTION_SETTLE_MS = 1200;
const APPROACH_DURATION_MS = 12000;
const NATURAL_DURATION_MS = 120000;

function formatEventCounts(counts: Record<string, number>): string {
  const entries = Object.entries(counts);
  if (entries.length === 0) return "Yok";
  return entries.map(([k, v]) => `${k} (${v})`).join(", ");
}

/**
 * Deterministic hands-free guided pre-test runner that coaches the user step-by-step
 * on the live screen, counts detected vs false-positive actions, runs timed checks,
 * and formats the summary table without modifying detector behavior.
 */
export class GuidedTestRunner {
  private stage: GuidedTestStageId = "idle";
  private stageStartedAtMs = 0;
  private settleUntilMs = 0;
  private calibrationCountdownDone = false;
  private calibrationEnoughTime = true;
  private timerNoticeShown = false;

  private actionIndex = 0;
  private lastTargetMoveEndedAtMs = -Infinity;
  private results: GuidedActionResult[] = [];
  private approachEvents: Record<string, number> = {};
  private naturalFalseEvents: Record<string, number> = {};
  private lastFeedback: string | null = null;
  private lastFeedbackKind: "ok" | "warn" | "info" = "info";

  private telemetry: GuidedTelemetrySnapshot = {
    resolution: "1280×720",
    fps: 0,
    pipelineP95Ms: 0,
    loopError: null,
  };

  public isRunning(): boolean {
    return this.stage !== "idle" && this.stage !== "completed";
  }

  public getStage(): GuidedTestStageId {
    return this.stage;
  }

  public start(nowMs: number): void {
    this.stage = "calibration";
    this.stageStartedAtMs = nowMs;
    this.settleUntilMs = nowMs;
    this.calibrationCountdownDone = false;
    this.calibrationEnoughTime = true;
    this.timerNoticeShown = false;
    this.actionIndex = 0;
    this.lastTargetMoveEndedAtMs = -Infinity;
    this.results = ACTION_STEPS.map((s) => ({
      action: s.action,
      detected: 0,
      target: 5,
      durationMs: 0,
      falseEvents: {},
      returnMoves: {},
    }));
    this.approachEvents = {};
    this.naturalFalseEvents = {};
    this.lastFeedback = "Kameradan 1.5–2 m geri çekilin (omuz ve kalça görünsün)...";
    this.lastFeedbackKind = "info";
  }

  public cancel(): void {
    this.stage = "idle";
    this.timerNoticeShown = false;
    this.lastFeedback = null;
  }

  public updateTelemetry(snapshot: Partial<GuidedTelemetrySnapshot>): void {
    const next: GuidedTelemetrySnapshot = { ...this.telemetry };
    if (snapshot.resolution !== undefined && snapshot.resolution.length > 0) {
      next.resolution = snapshot.resolution;
    }
    if (snapshot.fps !== undefined && snapshot.fps > 0) {
      next.fps = snapshot.fps;
    }
    if (snapshot.pipelineP95Ms !== undefined && snapshot.pipelineP95Ms > 0) {
      next.pipelineP95Ms = snapshot.pipelineP95Ms;
    }
    if (snapshot.loopError !== undefined) {
      if (this.stage !== "completed" || snapshot.loopError !== null) {
        next.loopError = snapshot.loopError;
      }
    }
    this.telemetry = next;
  }

  public tick(
    nowMs: number,
    postureStatus: PostureCalibrationStatus = "waiting"
  ): {
    stageChanged: boolean;
    calibrationCountdownTick?: number;
    calibrationCountdownCompleted?: boolean;
  } {
    if (this.stage === "idle" || this.stage === "completed") {
      return { stageChanged: false };
    }

    if (this.stage === "calibration") {
      const elapsedMs = Math.max(0, nowMs - this.stageStartedAtMs);
      const countdownEndMs = CALIBRATION_COUNTDOWN_SEC * 1000;

      if (elapsedMs < countdownEndMs) {
        const rem = Math.ceil((countdownEndMs - elapsedMs) / 1000);
        return { stageChanged: false, calibrationCountdownTick: rem };
      }

      if (!this.calibrationCountdownDone) {
        this.calibrationCountdownDone = true;
        this.lastFeedback = "Sabit durun, duruş referansı kilitleniyor...";
        this.lastFeedbackKind = "info";
        return { stageChanged: false, calibrationCountdownCompleted: true };
      }

      const waitAfterCountdownMs = elapsedMs - countdownEndMs;
      if (
        postureStatus === "calibrated" ||
        waitAfterCountdownMs >= CALIBRATION_LOCK_GRACE_MS
      ) {
        this.calibrationEnoughTime = postureStatus === "calibrated";
        this.enterActionStep(0, nowMs);
        return { stageChanged: true };
      }
      return { stageChanged: false };
    }

    // Action steps never auto-advance by timer or rep count; user clicks Sonraki.
    if (this.isActionStage(this.stage)) {
      return { stageChanged: false };
    }

    if (this.stage === "approach") {
      if (
        !this.timerNoticeShown &&
        nowMs - this.stageStartedAtMs >= APPROACH_DURATION_MS
      ) {
        this.timerNoticeShown = true;
        this.lastFeedback = "12 sn doldu — hazır olduğunuzda 'Sonraki Adım'a basın";
        this.lastFeedbackKind = "ok";
      }
      return { stageChanged: false };
    }

    if (this.stage === "natural") {
      if (
        !this.timerNoticeShown &&
        nowMs - this.stageStartedAtMs >= NATURAL_DURATION_MS
      ) {
        this.timerNoticeShown = true;
        this.lastFeedback = "2 dk doldu — 'Testi Bitir ve Raporla'ya basın";
        this.lastFeedbackKind = "ok";
      }
      return { stageChanged: false };
    }

    return { stageChanged: false };
  }

  public getDiagnosticContext(nowMs: number): {
    testStage: string;
    testSubphase: string;
  } {
    if (this.stage === "idle" || this.stage === "completed") {
      return { testStage: this.stage, testSubphase: "idle" };
    }
    if (this.stage === "calibration") {
      return { testStage: "calibration", testSubphase: "calibration" };
    }
    if (this.stage === "approach" || this.stage === "natural") {
      return { testStage: this.stage, testSubphase: this.stage };
    }
    if (nowMs < this.settleUntilMs) {
      return { testStage: this.stage, testSubphase: "settle" };
    }
    if (
      (this.stage === "MOVE_LEFT" || this.stage === "MOVE_RIGHT") &&
      nowMs - this.lastTargetMoveEndedAtMs <= 2200
    ) {
      return { testStage: this.stage, testSubphase: "return" };
    }
    return { testStage: this.stage, testSubphase: "action" };
  }

  public recordEvent(event: MotionEvent, nowMs: number): boolean {
    if (
      event.phase === "ended" &&
      (this.stage === "MOVE_LEFT" || this.stage === "MOVE_RIGHT") &&
      event.action === this.stage
    ) {
      this.lastTargetMoveEndedAtMs = nowMs;
      return false;
    }
    if (event.phase !== "started") return false;
    if (this.stage === "idle" || this.stage === "completed" || this.stage === "calibration") {
      return false;
    }

    if (this.isActionStage(this.stage)) {
      if (nowMs < this.settleUntilMs) {
        return false;
      }
      const res = this.results[this.actionIndex]!;
      if (event.action === res.action) {
        res.detected += 1;
        this.lastFeedbackKind = "ok";
        if (res.detected < res.target) {
          this.lastFeedback = `✓ ${res.action} algılandı (${res.detected}/${res.target})`;
        } else if (res.detected === res.target) {
          this.lastFeedback = `✓ ${res.action} ${res.target}/${res.target} algılandı! 5 denemeyi tamamladıysanız 'Sonraki Adım'a basın.`;
        } else {
          this.lastFeedback = `✓ ${res.action} algılandı (${res.detected} algılandı) — 'Sonraki Adım'a basabilirsiniz.`;
        }
        return true;
      }

      const oppositeMove =
        (res.action === "MOVE_LEFT" && event.action === "MOVE_RIGHT") ||
        (res.action === "MOVE_RIGHT" && event.action === "MOVE_LEFT");
      const diagCtx = this.getDiagnosticContext(nowMs);
      if (oppositeMove && diagCtx.testSubphase === "return") {
        res.returnMoves[event.action] = (res.returnMoves[event.action] ?? 0) + 1;
        this.lastFeedback = `↩ Merkeze dönüş adımı: ${event.action} (beklenen)`;
        this.lastFeedbackKind = "info";
        return true;
      }

      res.falseEvents[event.action] = (res.falseEvents[event.action] ?? 0) + 1;
      this.lastFeedback = `⚠ Yanlış olay: ${event.action} (beklenen: ${res.action})`;
      this.lastFeedbackKind = "warn";
      return true;
    }

    if (this.stage === "approach") {
      if (nowMs < this.settleUntilMs) return false;
      this.approachEvents[event.action] = (this.approachEvents[event.action] ?? 0) + 1;
      this.lastFeedback = `Algılanan: ${event.action}`;
      this.lastFeedbackKind = "info";
      return true;
    }

    if (this.stage === "natural") {
      if (nowMs < this.settleUntilMs) return false;
      this.naturalFalseEvents[event.action] =
        (this.naturalFalseEvents[event.action] ?? 0) + 1;
      this.lastFeedback = `⚠ Yanlış tetikleme: ${event.action}`;
      this.lastFeedbackKind = "warn";
      return true;
    }

    return false;
  }

  public skipStep(nowMs: number): void {
    if (this.stage === "calibration") {
      this.calibrationCountdownDone = true;
      this.enterActionStep(0, nowMs);
      return;
    }
    if (this.isActionStage(this.stage)) {
      this.advanceFromActionStep(nowMs);
      return;
    }
    if (this.stage === "approach") {
      this.enterNaturalStage(nowMs);
      return;
    }
    if (this.stage === "natural") {
      this.stage = "completed";
      this.lastFeedback = "Ön test tamamlandı.";
      this.lastFeedbackKind = "ok";
    }
  }

  public getView(nowMs: number): GuidedTestView {
    if (this.stage === "idle") {
      return {
        stage: "idle",
        stepNumber: 0,
        totalSteps: 8,
        title: "Rehberli Ön Test Hazır",
        instruction: "Tek tıkla başlatın: ekran size ne yapacağınızı adım adım gösterecek",
        hint: "Kamera başlatılmadıysa otomatik 1280×720 çözünürlükle açılır",
        remainingSec: 0,
        elapsedSec: 0,
        detectedCount: 0,
        targetCount: 5,
        lastFeedback: null,
        lastFeedbackKind: "info",
        calibrationEnoughTime: true,
        results: this.results,
        approachEvents: this.approachEvents,
        naturalFalseEvents: this.naturalFalseEvents,
        reportMarkdown: "",
      };
    }

    if (this.stage === "calibration") {
      const elapsedMs = Math.max(0, nowMs - this.stageStartedAtMs);
      const remSec = Math.max(
        0,
        Math.ceil((CALIBRATION_COUNTDOWN_SEC * 1000 - elapsedMs) / 1000)
      );
      return {
        stage: "calibration",
        stepNumber: 0,
        totalSteps: 8,
        title: "Hazırlık — Duruş Kalibrasyonu",
        instruction: "Omuzlar ve kalçalar görünecek kadar geri çekil, DİK dur",
        hint:
          remSec > 0
            ? `Hazırlanmak için ${remSec} sn...`
            : "Sabit durun, duruş kilitleniyor...",
        remainingSec: remSec,
        elapsedSec: Math.floor(elapsedMs / 1000),
        detectedCount: 0,
        targetCount: 0,
        lastFeedback: this.lastFeedback,
        lastFeedbackKind: this.lastFeedbackKind,
        calibrationEnoughTime: this.calibrationEnoughTime,
        results: this.results,
        approachEvents: this.approachEvents,
        naturalFalseEvents: this.naturalFalseEvents,
        reportMarkdown: "",
      };
    }

    if (this.isActionStage(this.stage)) {
      const spec = ACTION_STEPS[this.actionIndex]!;
      const res = this.results[this.actionIndex]!;
      const elapsedSec = Math.max(0, Math.floor((nowMs - this.stageStartedAtMs) / 1000));
      const settling = nowMs < this.settleUntilMs;
      return {
        stage: this.stage,
        stepNumber: this.actionIndex + 1,
        totalSteps: 8,
        title: spec.title,
        instruction: settling ? "Ortada dik dur, hazırlan..." : spec.instruction,
        hint: spec.hint,
        remainingSec: 0,
        elapsedSec,
        detectedCount: res.detected,
        targetCount: res.target,
        lastFeedback: this.lastFeedback,
        lastFeedbackKind: this.lastFeedbackKind,
        calibrationEnoughTime: this.calibrationEnoughTime,
        results: this.results,
        approachEvents: this.approachEvents,
        naturalFalseEvents: this.naturalFalseEvents,
        reportMarkdown: "",
      };
    }

    if (this.stage === "approach") {
      const elapsedMs = Math.max(0, nowMs - this.stageStartedAtMs);
      const remSec = Math.max(0, Math.ceil((APPROACH_DURATION_MS - elapsedMs) / 1000));
      return {
        stage: "approach",
        stepNumber: 7,
        totalSteps: 8,
        title: "Adım 7/8 — Yaklaşma / Uzaklaşma Testi",
        instruction: "Kameraya 1 adım YAKLAŞ, 2 sn bekle, GERİ çekil",
        hint:
          remSec > 0
            ? "Tetiklenen olaylar otomatik kaydediliyor"
            : "Süre doldu — hazır olduğunuzda 'Sonraki Adım'a basın",
        remainingSec: remSec,
        elapsedSec: Math.floor(elapsedMs / 1000),
        detectedCount: Object.values(this.approachEvents).reduce((a, b) => a + b, 0),
        targetCount: 0,
        lastFeedback: this.lastFeedback,
        lastFeedbackKind: this.lastFeedbackKind,
        calibrationEnoughTime: this.calibrationEnoughTime,
        results: this.results,
        approachEvents: this.approachEvents,
        naturalFalseEvents: this.naturalFalseEvents,
        reportMarkdown: "",
      };
    }

    if (this.stage === "natural") {
      const elapsedMs = Math.max(0, nowMs - this.stageStartedAtMs);
      const remSec = Math.max(0, Math.ceil((NATURAL_DURATION_MS - elapsedMs) / 1000));
      return {
        stage: "natural",
        stepNumber: 8,
        totalSteps: 8,
        title: "Adım 8/8 — 2 Dakika Doğal Hareket",
        instruction: "Normal dur, konuş, sağa-sola bak (6 hareketi yapma)",
        hint:
          remSec > 0
            ? "Yanlış çıkan her olay otomatik sayılıyor"
            : "2 dk doldu — 'Testi Bitir ve Raporla'ya basın",
        remainingSec: remSec,
        elapsedSec: Math.floor(elapsedMs / 1000),
        detectedCount: Object.values(this.naturalFalseEvents).reduce((a, b) => a + b, 0),
        targetCount: 0,
        lastFeedback: this.lastFeedback,
        lastFeedbackKind: this.lastFeedbackKind,
        calibrationEnoughTime: this.calibrationEnoughTime,
        results: this.results,
        approachEvents: this.approachEvents,
        naturalFalseEvents: this.naturalFalseEvents,
        reportMarkdown: "",
      };
    }

    return {
      stage: "completed",
      stepNumber: 8,
      totalSteps: 8,
      title: "Ön Test Tamamlandı — Rapor Hazır",
      instruction: "Raporu kopyalayıp doğrudan sohbete yapıştırabilirsiniz",
      hint: "Yeni test için Yeniden Başlat'a basabilirsiniz",
      remainingSec: 0,
      elapsedSec: 0,
      detectedCount: 0,
      targetCount: 0,
      lastFeedback: this.lastFeedback,
      lastFeedbackKind: "ok",
      calibrationEnoughTime: this.calibrationEnoughTime,
      results: this.results,
      approachEvents: this.approachEvents,
      naturalFalseEvents: this.naturalFalseEvents,
      reportMarkdown: this.buildReportMarkdown(),
    };
  }

  public buildReportMarkdown(): string {
    const errText = this.telemetry.loopError ? this.telemetry.loopError : "Yok";
    const calTimeText = this.calibrationEnoughTime
      ? "Evet (6 sn rehberli)"
      : "Bekleme süresi aşıldı / manuel geçildi";

    const rows = this.results
      .map((r) => {
        const retText =
          Object.keys(r.returnMoves).length > 0
            ? ` (dönüş: ${formatEventCounts(r.returnMoves)})`
            : "";
        const durText = `${Math.round(r.durationMs / 1000)} sn`;
        return `| \`${r.action}\` | ${r.detected} (hedef: ${r.target}) | ${durText} | ${formatEventCounts(r.falseEvents)}${retText} |`;
      })
      .join("\n");

    return [
      `Çözünürlük: ${this.telemetry.resolution} | FPS: ${this.telemetry.fps} | Pipeline P95: ${this.telemetry.pipelineP95Ms.toFixed(1)} ms`,
      `Kalibrasyon kilidi: ${calTimeText}`,
      `Ekranda hata metni: ${errText}`,
      "",
      "| Hareket | Algılanan | Süre | Yanlış çıkan olay |",
      "|---|---|---|---|",
      rows,
      "",
      `Yaklaşıp uzaklaşma sonucu: ${formatEventCounts(this.approachEvents)}`,
      `2 dk doğal harekette yanlış olaylar: ${formatEventCounts(this.naturalFalseEvents)}`,
    ].join("\n");
  }

  private isActionStage(stage: GuidedTestStageId): boolean {
    return ACTION_STEPS.some((s) => s.action === stage);
  }

  private enterActionStep(index: number, nowMs: number): void {
    this.actionIndex = index;
    this.lastTargetMoveEndedAtMs = -Infinity;
    this.timerNoticeShown = false;
    const spec = ACTION_STEPS[index]!;
    this.stage = spec.action;
    this.stageStartedAtMs = nowMs;
    this.settleUntilMs = nowMs + ACTION_SETTLE_MS;
    this.lastFeedback = `Hazırlan: ${spec.instruction}`;
    this.lastFeedbackKind = "info";
  }

  private advanceFromActionStep(nowMs: number): void {
    const current = this.results[this.actionIndex];
    if (current) {
      current.durationMs = Math.max(0, nowMs - this.stageStartedAtMs);
    }
    if (this.actionIndex + 1 < ACTION_STEPS.length) {
      this.enterActionStep(this.actionIndex + 1, nowMs);
      return;
    }
    this.stage = "approach";
    this.stageStartedAtMs = nowMs;
    this.settleUntilMs = nowMs + ACTION_SETTLE_MS;
    this.timerNoticeShown = false;
    this.lastFeedback = "1 adım yaklaş, 2 sn bekle, geri çekil...";
    this.lastFeedbackKind = "info";
  }

  private enterNaturalStage(nowMs: number): void {
    this.stage = "natural";
    this.stageStartedAtMs = nowMs;
    this.settleUntilMs = nowMs + ACTION_SETTLE_MS;
    this.timerNoticeShown = false;
    this.lastFeedback = "2 dakika doğal duruş başladı...";
    this.lastFeedbackKind = "info";
  }
}
