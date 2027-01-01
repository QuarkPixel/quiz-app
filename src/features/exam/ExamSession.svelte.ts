import { untrack } from "svelte";
import { COPY_STATUS_RESET_MS } from "@/config";
import { toastStore } from "@/features/toast.svelte";
import { activeWork } from "@/features/sync/activeWork.svelte";
import { syncEngine } from "@/features/sync/engine.svelte";
import { same } from "@/features/sync/model/same";
import type {
  CopyQuestionOptions,
  CopyQuestionResult,
  CopyQuestionStatus,
} from "@/quiz/session/types";
import { QuestionCopyPattern } from "@/quiz/types/types";
import { appSound } from "@/sound";
import {
  createEmptyStoredState,
  loadStoredQuestions,
  loadStoredState,
  sameQuestions,
  saveState,
  subscribeStoredStateWrite,
} from "@/store";
import type {
  ExamAnswerValue,
  ExamAttempt,
  ExamConfig,
  ExamHighlight,
  ExamQuestion,
  ExamRecord,
  ExamStoredState,
  StoredState,
} from "@/types";
import { formatExamQuestionCopyText } from "./format";
import { buildExamHeatmapCells } from "./overview";
import {
  computeWeightedProgress,
  isExamQuestionAnswered,
  summarizeAttemptScores,
  type ExamAttemptScoreSummary,
  type ExamWeightedProgress,
} from "./scoring";
import { sanitizeExamSettings } from "./settings";
import {
  addAttemptHighlight,
  applyManualGrade,
  archiveExamRecord,
  createEmptyExamStoredState,
  createExamAttempt,
  deleteExamRecord,
  pruneExamState,
  removeAttemptHighlight,
  submitExamAttempt,
  toggleAttemptHighlight,
  toggleAttemptMark,
} from "./state";

const TIMER_TICK_MS = 1000;
const TIMER_PERSIST_INTERVAL_MS = 10_000;
/** 单选 / 判断题选完自动跳到下一题的默认延迟（毫秒）。 */
export const EXAM_AUTO_NEXT_DELAY_MS = 180;

/**
 * 考试模式会话：基于 Svelte 5 runes 管理当前作答、计时、标记、划重点、
 * 交卷归档、人工批改与历史记录持久化。
 */
export class ExamSession {
  readonly bankId: string;
  questions: ExamQuestion[] = $state([]);
  storedState: StoredState = $state(createEmptyStoredState());
  examState: ExamStoredState = $state(createEmptyExamStoredState());
  /** 计时器当前毫秒快照（独立响应式字段，避免每秒浅拷贝整份 `examState`）。 */
  elapsedMs: number = $state(0);
  /** 最近一次交卷归档的记录 ID（供视图层在任意入口交卷后立即进入批改页）。 */
  lastSubmittedRecordId: string | null = $state(null);
  /** 复制当前题目按钮三态。 */
  copyQuestionStatus: CopyQuestionStatus = $state("idle");

  private timerId: ReturnType<typeof setInterval> | null = null;
  private lastTickAt: number | null = null;
  private lastTimerPersistAt = 0;
  private timerDirty = false;
  private autoNextTimer: ReturnType<typeof setTimeout> | null = null;
  private copyQuestionResetTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribeStorage: (() => void) | null = null;
  private visibilityListener: (() => void) | null = null;

  constructor(bankId: string, initialQuestions: ExamQuestion[]) {
    this.bankId = bankId;
    this.questions = initialQuestions;
    const loaded = loadStoredState(bankId);
    this.storedState = loaded;
    const validIds = new Set(initialQuestions.map((q) => q.id));
    this.examState =
      pruneExamState(loaded.exam, validIds) ?? createEmptyExamStoredState();
    this.elapsedMs = this.examState.activeAttempt?.elapsedMs ?? 0;

    this.unsubscribeStorage = subscribeStoredStateWrite((changedBankId) => {
      if (changedBankId === this.bankId) {
        this.reloadFromStorage();
      }
    });

    if (typeof document !== "undefined") {
      const onVisibilityChange = () => {
        if (document.visibilityState === "hidden" && this.timerDirty) {
          this.flushTimerDelta();
          this.persist();
        }
      };
      document.addEventListener("visibilitychange", onVisibilityChange);
      this.visibilityListener = () => {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      };
    }
  }

  // ── 派生属性 ──────────────────────────────────────────────────────────────

  get showPool(): boolean {
    return this.storedState.ui.showPool;
  }

  get activeAttempt(): ExamAttempt | undefined {
    return this.examState.activeAttempt;
  }

  get records(): ExamRecord[] {
    return this.examState.records;
  }

  get defaultConfig(): ExamConfig {
    return this.examState.defaultConfig;
  }

  get autoNextOnSelection(): boolean {
    return this.examState.autoNextOnSelection === true;
  }

  setAutoNextOnSelection(next: boolean): void {
    if (!next) {
      this.cancelAutoNext();
    }
    this.examState = {
      ...this.examState,
      autoNextOnSelection: next,
    };
    this.persist();
  }

  get currentQuestion(): ExamQuestion | null {
    const id = this.examState.activeAttempt?.currentId;
    if (!id) return this.questions[0] ?? null;
    return this.questions.find((q) => q.id === id) ?? this.questions[0] ?? null;
  }

  get currentIndex(): number {
    const cur = this.currentQuestion;
    if (!cur) return -1;
    return this.questions.findIndex((q) => q.id === cur.id);
  }

  get durationMs(): number | null {
    const minutes =
      this.examState.activeAttempt?.config.durationMinutes ?? null;
    if (minutes === null || minutes <= 0) return null;
    return minutes * 60_000;
  }

  get remainingMs(): number | null {
    const total = this.durationMs;
    if (total === null) return null;
    return Math.max(0, total - this.elapsedMs);
  }

  get isTimeUp(): boolean {
    const attempt = this.examState.activeAttempt;
    if (!attempt || attempt.timeUpPrompted) return false;
    const rem = this.remainingMs;
    return rem !== null && rem <= 0;
  }

  get weightedProgress(): ExamWeightedProgress {
    const attempt = this.examState.activeAttempt;
    return computeWeightedProgress(
      this.questions,
      attempt?.answers ?? {},
      this.elapsedMs,
      attempt?.config.durationMinutes ?? null,
      attempt?.markedIds ?? [],
    );
  }

  get heatmapCells() {
    const attempt = this.examState.activeAttempt;
    return buildExamHeatmapCells(
      this.questions,
      attempt?.answers ?? {},
      attempt?.markedIds ?? [],
      attempt?.currentId ?? null,
    );
  }

  // ── 生命周期与存储同步 ─────────────────────────────────────────────────────

  destroy(): void {
    this.flushTimerDelta();
    const shouldFlush = this.timerDirty;
    this.stopTimer();
    this.cancelAutoNext();
    this.resetCopyQuestionStatus();
    this.unsubscribeStorage?.();
    this.unsubscribeStorage = null;
    this.visibilityListener?.();
    this.visibilityListener = null;
    if (shouldFlush) {
      this.persist();
    }
  }

  /** 题库原地更新（编辑题目 / 同步更新）时同步内存题表并裁剪孤立引用。 */
  updateQuestions(next: ExamQuestion[]): void {
    if (sameQuestions(this.questions, next)) return;
    this.questions = next;
    const validIds = new Set(next.map((q) => q.id));
    const currentExam = untrack(() => this.examState);
    const pruned =
      pruneExamState(currentExam, validIds) ?? createEmptyExamStoredState();
    if (
      pruned.activeAttempt &&
      pruned.activeAttempt.currentId === null &&
      next.length > 0
    ) {
      pruned.activeAttempt = {
        ...pruned.activeAttempt,
        currentId: next[0].id,
      };
    }
    if (!same(pruned, currentExam)) {
      this.examState = pruned;
      this.persist();
    }
  }

  reloadFromStorage(): void {
    const wasRunning = this.timerId !== null;
    this.stopTimer();
    this.cancelAutoNext();
    this.timerDirty = false;
    this.lastSubmittedRecordId = null;

    const diskQuestions = loadStoredQuestions<ExamQuestion>(this.bankId);
    if (diskQuestions && !sameQuestions(diskQuestions, this.questions)) {
      this.questions = diskQuestions;
    }
    const loaded = loadStoredState(this.bankId);
    const validIds = new Set(this.questions.map((q) => q.id));
    this.storedState = loaded;
    this.examState =
      pruneExamState(loaded.exam, validIds) ?? createEmptyExamStoredState();
    this.elapsedMs = this.examState.activeAttempt?.elapsedMs ?? 0;

    if (wasRunning && this.examState.activeAttempt) {
      this.startTimer();
    }
  }

  private syncElapsedToAttempt(): void {
    const attempt = untrack(() => this.examState.activeAttempt);
    if (!attempt) return;
    const elapsed = untrack(() => this.elapsedMs);
    if (attempt.elapsedMs !== elapsed) {
      this.examState = {
        ...untrack(() => this.examState),
        activeAttempt: { ...attempt, elapsedMs: elapsed },
      };
    }
  }

  private persist(): void {
    this.syncElapsedToAttempt();
    this.timerDirty = false;
    this.lastTimerPersistAt = Date.now();
    const nextStored: StoredState = {
      ...untrack(() => this.storedState),
      exam: untrack(() => this.examState),
    };
    this.storedState = nextStored;
    saveState(this.bankId, nextStored);
  }

  private flushTimerDelta(): void {
    if (this.timerId === null || this.lastTickAt === null) return;
    const now = Date.now();
    const delta = Math.max(0, now - this.lastTickAt);
    this.lastTickAt = now;
    if (delta > 0) {
      this.elapsedMs = untrack(() => this.elapsedMs) + delta;
      this.timerDirty = true;
    }
  }

  private startTimer(): void {
    if (this.timerId !== null || typeof setInterval === "undefined") return;
    const now = Date.now();
    this.lastTickAt = now;
    this.lastTimerPersistAt = now;
    this.timerId = setInterval(() => {
      const attempt = untrack(() => this.examState.activeAttempt);
      if (!attempt) {
        this.stopTimer();
        return;
      }
      const tickNow = Date.now();
      const delta =
        this.lastTickAt !== null ? Math.max(0, tickNow - this.lastTickAt) : 0;
      this.lastTickAt = tickNow;
      if (delta === 0) return;

      this.elapsedMs = untrack(() => this.elapsedMs) + delta;
      this.timerDirty = true;
      if (tickNow - this.lastTimerPersistAt >= TIMER_PERSIST_INTERVAL_MS) {
        this.persist();
      }
    }, TIMER_TICK_MS);
  }

  /** 暂停计时器并立即刷盘当前已用时（例如返回考试首页时）。 */
  pauseTimer(): void {
    this.flushTimerDelta();
    const shouldFlush = this.timerDirty;
    this.stopTimer();
    this.cancelAutoNext();
    if (shouldFlush) {
      this.persist();
    }
  }

  /** 恢复计时器（仅当存在进行中的考试时生效，由答题态显式调用）。 */
  resumeTimer(): void {
    if (this.examState.activeAttempt) {
      this.startTimer();
    }
  }

  private stopTimer(): void {
    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    this.lastTickAt = null;
  }

  // ── 自动跳题定时器 ────────────────────────────────────────────────────────

  /** 取消挂起的自动跳题定时器。 */
  cancelAutoNext(): void {
    if (this.autoNextTimer !== null) {
      clearTimeout(this.autoNextTimer);
      this.autoNextTimer = null;
    }
  }

  /**
   * 预约在 `delayMs` 后自动跳到下一题（仅当开启 `autoNextOnSelection` 且仍停留在 `questionId` 时生效）。
   */
  scheduleAutoNext(
    questionId: string,
    delayMs: number = EXAM_AUTO_NEXT_DELAY_MS,
  ): void {
    this.cancelAutoNext();
    if (!this.autoNextOnSelection || !this.activeAttempt) return;
    if (this.currentQuestion?.id !== questionId) return;
    if (
      this.currentIndex < 0 ||
      this.currentIndex >= this.questions.length - 1
    ) {
      return;
    }
    this.autoNextTimer = setTimeout(() => {
      this.autoNextTimer = null;
      if (
        this.autoNextOnSelection &&
        this.activeAttempt &&
        this.currentQuestion?.id === questionId &&
        this.currentIndex >= 0 &&
        this.currentIndex < this.questions.length - 1
      ) {
        this.goToNextQuestion();
      }
    }, delayMs);
  }

  // ── UI 偏好与剪贴板 ───────────────────────────────────────────────────────

  togglePool(): void {
    this.setPoolOpen(!this.storedState.ui.showPool);
  }

  setPoolOpen(open: boolean): void {
    if (this.storedState.ui.showPool === open) return;
    this.storedState = {
      ...untrack(() => this.storedState),
      ui: {
        ...untrack(() => this.storedState.ui),
        showPool: open,
      },
    };
    this.persist();
    appSound.play(open ? "pool-expand" : "pool-collapse");
  }

  async copyCurrentQuestion(
    options: CopyQuestionOptions = {},
    pattern: QuestionCopyPattern = QuestionCopyPattern.QuestionOnly,
  ): Promise<CopyQuestionResult> {
    const question = this.currentQuestion;
    if (!question) return "unavailable";
    const userAnswer = this.examState.activeAttempt?.answers[question.id];
    return this.writeQuestionToClipboard(
      question,
      userAnswer,
      pattern,
      options,
      true,
    );
  }

  async copyQuestion(
    question: ExamQuestion,
    options: CopyQuestionOptions = {},
    pattern: QuestionCopyPattern = QuestionCopyPattern.QuestionWithAnswer,
    userAnswer?: ExamAnswerValue,
  ): Promise<CopyQuestionResult> {
    return this.writeQuestionToClipboard(
      question,
      userAnswer,
      pattern,
      options,
      false,
    );
  }

  private async writeQuestionToClipboard(
    question: ExamQuestion,
    userAnswer: ExamAnswerValue | undefined,
    pattern: QuestionCopyPattern,
    options: CopyQuestionOptions,
    trackStatus: boolean,
  ): Promise<CopyQuestionResult> {
    const text = formatExamQuestionCopyText(question, userAnswer, pattern);
    try {
      const { writeText } = await import("clipboard-polyfill");
      await writeText(text);
      if (trackStatus) this.setCopyQuestionStatus("copied");
      if (options.announce) {
        toastStore.show(
          "题目已复制到剪贴板",
          "可直接粘贴到任意位置。",
          "success",
        );
      }
      appSound.play("clipboard-copy");
      return "copied";
    } catch {
      if (trackStatus) this.setCopyQuestionStatus("error");
      if (options.announce) {
        toastStore.show(
          "复制失败",
          "当前浏览器不允许写入剪贴板。",
          "destructive",
        );
      }
      appSound.play("action-failed");
      return "error";
    }
  }

  private resetCopyQuestionStatus(): void {
    if (this.copyQuestionResetTimer) {
      clearTimeout(this.copyQuestionResetTimer);
      this.copyQuestionResetTimer = null;
    }
    this.copyQuestionStatus = "idle";
  }

  private setCopyQuestionStatus(status: CopyQuestionStatus): void {
    if (this.copyQuestionResetTimer) {
      clearTimeout(this.copyQuestionResetTimer);
    }
    this.copyQuestionStatus = status;
    this.copyQuestionResetTimer = setTimeout(() => {
      this.copyQuestionStatus = "idle";
      this.copyQuestionResetTimer = null;
    }, COPY_STATUS_RESET_MS);
  }

  // ── 考试配置与流程控制 ─────────────────────────────────────────────────────

  updateDefaultConfig(config: Partial<ExamConfig>): void {
    const next = sanitizeExamSettings({
      ...this.examState.defaultConfig,
      ...config,
    });
    this.examState = {
      ...this.examState,
      defaultConfig: next,
    };
    this.persist();
  }

  startExam(config?: Partial<ExamConfig>): void {
    this.cancelAutoNext();
    const merged = sanitizeExamSettings({
      ...this.examState.defaultConfig,
      ...config,
    });
    const attempt = createExamAttempt({
      questions: this.questions,
      config: merged,
    });
    this.elapsedMs = 0;
    this.lastSubmittedRecordId = null;
    this.resetCopyQuestionStatus();
    this.examState = {
      ...this.examState,
      defaultConfig: merged,
      activeAttempt: attempt,
    };
    this.persist();
    this.startTimer();
  }

  updateActiveConfig(config: Partial<ExamConfig>): void {
    const attempt = this.examState.activeAttempt;
    if (!attempt) return;
    const nextConfig = sanitizeExamSettings({ ...attempt.config, ...config });
    const nextDurationMs =
      nextConfig.durationMinutes !== null && nextConfig.durationMinutes > 0
        ? nextConfig.durationMinutes * 60_000
        : null;
    const resetTimeUpPrompt =
      nextDurationMs === null || this.elapsedMs < nextDurationMs;
    this.examState = {
      ...this.examState,
      activeAttempt: {
        ...attempt,
        config: nextConfig,
        timeUpPrompted: resetTimeUpPrompt ? false : attempt.timeUpPrompted,
      },
    };
    this.persist();
  }

  goToQuestion(questionId: string): void {
    const attempt = this.examState.activeAttempt;
    if (!attempt) return;
    if (!this.questions.some((q) => q.id === questionId)) return;
    this.cancelAutoNext();
    this.resetCopyQuestionStatus();
    this.examState = {
      ...this.examState,
      activeAttempt: { ...attempt, currentId: questionId },
    };
    this.persist();
  }

  goToNextQuestion(): void {
    const idx = this.currentIndex;
    if (idx < 0 || idx >= this.questions.length - 1) return;
    this.goToQuestion(this.questions[idx + 1].id);
  }

  goToPrevQuestion(): void {
    const idx = this.currentIndex;
    if (idx <= 0) return;
    this.goToQuestion(this.questions[idx - 1].id);
  }

  setAnswer(questionId: string, value: ExamAnswerValue | undefined): void {
    const attempt = this.examState.activeAttempt;
    if (!attempt) return;
    const answers = { ...attempt.answers };
    if (value === undefined || !isExamQuestionAnswered(value)) {
      delete answers[questionId];
    } else {
      answers[questionId] = value;
    }
    this.examState = {
      ...this.examState,
      activeAttempt: { ...attempt, answers },
    };
    this.persist();
  }

  toggleMark(questionId: string): void {
    const attempt = this.examState.activeAttempt;
    if (!attempt) return;
    this.examState = {
      ...this.examState,
      activeAttempt: toggleAttemptMark(attempt, questionId),
    };
    this.persist();
  }

  addHighlight(
    questionId: string,
    input: Omit<ExamHighlight, "id"> & { id?: string },
  ): void {
    const attempt = this.examState.activeAttempt;
    if (!attempt) return;
    const nextAttempt = addAttemptHighlight(attempt, questionId, input);
    if (nextAttempt === attempt) return;
    this.examState = {
      ...this.examState,
      activeAttempt: nextAttempt,
    };
    this.persist();
  }

  removeHighlight(questionId: string, highlightId: string): void {
    const attempt = this.examState.activeAttempt;
    if (!attempt) return;
    const nextAttempt = removeAttemptHighlight(
      attempt,
      questionId,
      highlightId,
    );
    if (nextAttempt === attempt) return;
    this.examState = {
      ...this.examState,
      activeAttempt: nextAttempt,
    };
    this.persist();
  }

  toggleHighlight(
    questionId: string,
    input: Omit<ExamHighlight, "id"> & { id?: string },
  ): void {
    const attempt = this.examState.activeAttempt;
    if (!attempt) return;
    const nextAttempt = toggleAttemptHighlight(attempt, questionId, input);
    if (nextAttempt === attempt) return;
    this.examState = {
      ...this.examState,
      activeAttempt: nextAttempt,
    };
    this.persist();
  }

  dismissTimeUp(): void {
    const attempt = this.examState.activeAttempt;
    if (!attempt || attempt.timeUpPrompted) return;
    this.examState = {
      ...this.examState,
      activeAttempt: { ...attempt, timeUpPrompted: true },
    };
    this.persist();
  }

  clearLastSubmittedRecordId(): void {
    this.lastSubmittedRecordId = null;
  }

  /**
   * 交卷：停止计时、自动判分并立即归档为一条已考记录（清空 `activeAttempt`）。
   * 返回归档后的 `record.id`，无进行中考试时返回 `null`。
   */
  submit(): string | null {
    const attempt = this.examState.activeAttempt;
    if (!attempt) return null;
    this.flushTimerDelta();
    this.stopTimer();
    this.cancelAutoNext();
    const record = submitExamAttempt(
      { ...attempt, elapsedMs: this.elapsedMs },
      this.questions,
    );
    this.examState = archiveExamRecord(this.examState, record);
    this.resetCopyQuestionStatus();
    this.elapsedMs = 0;
    this.lastSubmittedRecordId = record.id;
    this.persist();
    activeWork.setBusy(this.bankId, false);
    void syncEngine.flush();
    return record.id;
  }

  /** 人工批改指定已归档记录中的单道题（复用批量批改路径并触发云同步 flush）。 */
  gradeQuestion(questionId: string, score: number, recordId: string): void {
    this.applyGradesBatch({ [questionId]: score }, recordId);
  }

  /**
   * 批量写入人工批改分数到指定已归档记录（例如导入 AI 批改 JSON）。
   * 返回实际更新的题目数。
   */
  applyGradesBatch(scores: Record<string, number>, recordId: string): number {
    const entries = Object.entries(scores);
    if (entries.length === 0) return 0;

    const recordIndex = this.examState.records.findIndex(
      (r) => r.id === recordId,
    );
    if (recordIndex === -1) return 0;

    const questionMap = new Map<string, ExamQuestion>();
    for (const q of this.questions) {
      questionMap.set(q.id, q);
    }

    let updatedRecord = this.examState.records[recordIndex];
    let count = 0;
    for (const [questionId, score] of entries) {
      const question = questionMap.get(questionId);
      if (!question) continue;
      updatedRecord = applyManualGrade(updatedRecord, question, score);
      count += 1;
    }
    if (count === 0) return 0;

    const nextRecords = [...this.examState.records];
    nextRecords[recordIndex] = updatedRecord;
    this.examState = {
      ...this.examState,
      records: nextRecords,
    };
    this.persist();
    void syncEngine.flush();
    return count;
  }

  deleteRecord(recordId: string): void {
    const next = deleteExamRecord(this.examState, recordId);
    if (next === this.examState) return;
    this.examState = next;
    this.persist();
    void syncEngine.flush();
    appSound.play("progress-reset");
  }

  clearRecords(): void {
    if (this.examState.records.length === 0) return;
    this.examState = {
      ...this.examState,
      records: [],
    };
    this.persist();
    void syncEngine.flush();
    appSound.play("progress-reset");
  }

  summarizeRecord(record: ExamRecord): ExamAttemptScoreSummary {
    return summarizeAttemptScores(
      this.questions,
      record.grades,
      record.config.targetMaxScore,
    );
  }
}
