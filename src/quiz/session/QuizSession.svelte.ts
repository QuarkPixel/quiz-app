/**
 * QuizSession：答题流的状态层。
 *
 * 把 QuizView 之前的所有 reactive state、derived、actions 聚合到一个 class。
 * 子组件通过 useQuizSession() 拿到实例，避免 prop drilling。
 *
 * 副作用（flash / toast）通过构造时注入的 deps 调用，方便单测 mock。
 *
 * ── 「屏上现在是什么」只有一份真相 ──────────────────────────────────────────
 *
 * 出题 / 判分 / 新题预告这一串以前是四个独立字段（`currentQuestion` /
 * `showResult` / `isCorrect` / `isPreviewingNewQuestion`）拼出来的，能拼出
 * 一大堆不存在的画面，于是每个读它的地方都得自己再判一次。现在整屏状态是
 * `this.flow`（`QuizFlow`，见 `./quizFlow`）——**所有转移都走那里的纯函数**，
 * 对外只留只读 getter（`currentQuestion` / `showResult` / `isCorrect` /
 * `isPreviewingNewQuestion` / `currentNewQuestion`），子组件的写法不用改。
 *
 * 作答草稿（`selectedAnswers` / `blankAnswerInputs` / `shuffledOptions`）不在
 * 那台机器里：它们是用户正在填的表单，换题时由 `selectNext()` 清空。
 *
 * ── 刷新 / 换设备后停在同一道题 ────────────────────────────────────────────
 *
 * `flow` 活在内存里，刷新即回到 `empty`。所以「停在哪一道、答到哪一步」另外
 * 落一份 `StoredState.quizSession`（模型见 `./quizSession.ts`）：
 *   - `initialize()` 先试 `restoreQuizSession()`，失败才正常出题；
 *   - `selectNext()` / `submit()` 把当前状态写回；
 *   - 判分页也能恢复（对错 + 作答 + 选项顺序），但**判分前快照不落盘**，
 *     所以恢复之后「视作正确」不可用（`canTreatAsCorrect === false`）。
 */

import { tick } from "svelte";
import type {
  ActivePoolItem,
  Question,
  QuestionType,
  RuntimeState,
  StoredState,
} from "@/types";
import type { QuizBank } from "@/source/types";
import {
  GlobalSettingsStore,
  globalSettingsStore,
} from "@/features/globalSettings.svelte";
import { loadStoredQuestions, sameQuestions } from "@/store";
import {
  applyAnswer,
  buildFilterOptions,
  canSubmitCurrentAnswer,
  computeLearningSegments,
  createResetRuntimeState,
  evaluateAnswer,
  fillActivePool,
  getActivePoolItem,
  getAvailableQuestionTypes,
  getRequiredStreak,
  getStats,
  hasShownActivePoolOutsideFilter,
  loadRuntimeState,
  rebuildRuntimeState,
  rebuildRuntimeStateForFilterChange,
  reconcileAfterSettingsChange,
  sanitizeBankSettings,
  saveState,
  selectNextFromPool,
  type FilterChangeActivePoolPolicy,
} from "@/features/quiz";
import { QUESTION_TYPES_LOGIC } from "../types/registry-logic";
import {
  QuestionCopyPattern,
  type QuestionCopyContext,
  type ShuffledOption,
} from "../types/types";
import { appSound } from "@/sound";
import { syncEngine } from "@/features/sync/engine.svelte";
import { nextRev } from "@/lib/rev";
import { SWAP_LEAVING_ATTR } from "@/lib/transitions/swap";
import type {
  CopyQuestionOptions,
  CopyQuestionResult,
} from "@/quiz/session/types";
import {
  EMPTY_COPY_CONTEXT,
  ProgressSessionBase,
  type SessionDeps,
} from "@/quiz/session/ProgressSessionBase.svelte";
import {
  applyMasterQuestions,
  applyUnmasterQuestions,
  diffNewlyPooledQuestions,
} from "./quizMastery";
import {
  buildShuffledOptions,
  emptyBlankInputs,
  markQuestionShownInPool,
  reconcileQuizBankUpdate,
  resolveRestoredQuizSession,
  restoreShuffledOptions,
  rewindAnswerAndApplyCorrect,
} from "./quizSessionRestore";
import {
  EMPTY_QUIZ_FLOW,
  advance,
  answerIsCorrect,
  ask,
  askRetrying,
  dropQueuedIds,
  enqueue,
  judge,
  markCorrect,
  nextQueuedOf,
  questionOf,
  queuedOf,
  resetFlow,
  retainQueuedIds,
  retry,
  rewindOf,
  showsAnswer,
  type QuizFlow,
} from "./quizFlow";
import { createQuizSession } from "./quizSession";

/** 两个模式共用的 deps 形状，保留旧名字方便调用方按模式引用。 */
export type QuizSessionDeps = SessionDeps;

/**
 * 刷题模式底部主按钮左侧的次级辅助动作（单一真相源，与 `QuizFlow` 互斥一一对应）：
 * - `none`：无辅助动作
 * - `treat-as-correct`：首次判错且持有判分前快照 → 回滚并按答对重算
 * - `skip-retry`：填空订正重写流程中（重写输入页 `retrying`，或重填再次答错/恢复后的判分页）
 *   → 不改首次答错已结算的进度，直接跳过重写进入下一题
 */
export type QuizSecondaryAction = "none" | "treat-as-correct" | "skip-retry";

export const SUBMIT_COOLDOWN_MS = 500;

export class QuizSession extends ProgressSessionBase {
  bank: QuizBank = $state.raw(null as unknown as QuizBank);
  questions: Question[] = $state.raw([]);
  readonly bankId!: string;
  availableQuestionTypes = $derived(getAvailableQuestionTypes(this.questions));
  filterOptions = $derived(buildFilterOptions(this.questions));

  // === 答题流 state ===
  appState: RuntimeState = $state(null as unknown as RuntimeState);
  /** 屏上的状态机（出题中 / 已判分 / 新题预告 / 空）。 */
  private flow: QuizFlow = $state(EMPTY_QUIZ_FLOW);
  /**
   * 上一次**真正出过**的题（加权选题用它避开刚答完的那一道）。
   *
   * 不能拿 `currentQuestion` 代替：预告态屏上是刚入池的新题，而这里要避开的是
   * 「用户刚刚作答过的那道」——它已经不在屏上了，却仍然是下一题最不该出现的。
   */
  private lastAskedId: string | null = null;
  private questionShownAt = -Infinity;
  /** 作答草稿：用户正在填的表单，换题时清空（不属于状态机）。 */
  shuffledOptions: ShuffledOption[] = $state([]);
  selectedAnswers: number[] = $state([]);
  blankAnswerInputs: string[] = $state([]);

  /**
   * 出题序号：每次 `selectNext()` 都 +1，UI 用它做换题过渡的 `{#key}`。
   *
   * 与记忆模式的同名字段口径一致：按「一次出题」而不是「一道题」计数——
   * 同一道题被排回池子再次出现时也算新的一次展示，照样该淡入。
   */
  presentationSeq = $state(0);

  /**
   * 是否已为当前这次「所有题目已掌握」播放过完成音。
   * 仅在作答/标熟/推进首次进入完成页时响一声；初始化已完成的题库、刷新、
   * 外部同步或导入进度不响，重置进度后复位。
   */
  private completionSoundPlayed = false;

  // === 筛选变更确认 state ===
  pendingFilterType: QuestionType | "all" | null = $state(null);

  // === derived ===
  stats = $derived(getStats(this.questions, this.appState));
  currentTypeDef = $derived(
    this.currentQuestion
      ? QUESTION_TYPES_LOGIC[this.currentQuestion.type]
      : null,
  );
  currentPoolItem: ActivePoolItem | undefined = $derived(
    this.currentQuestion
      ? getActivePoolItem(this.appState, this.currentQuestion.id)
      : undefined,
  );
  requiredStreak = $derived(
    this.currentPoolItem
      ? getRequiredStreak(this.currentPoolItem, this.appState)
      : 1,
  );
  learningSegments = $derived(
    computeLearningSegments(this.questions, this.appState),
  );
  allMastered = $derived.by(() => {
    if (this.questions.length === 0) return false;
    const masteredSet = new Set(this.appState.masteredIds);
    return this.questions.every((q) => masteredSet.has(q.id));
  });

  // === 屏上状态（只读投影，写法与旧字段一致） ===

  /** 屏上那道题；空状态 / 预告态之外的任何时候都有值。 */
  get currentQuestion(): Question | null {
    return questionOf(this.flow);
  }

  /** 是否已经亮出答案（判分后 / 新题预告）。 */
  get showResult(): boolean {
    return showsAnswer(this.flow);
  }

  /** 画面上的对错（预告态恒为 true：它展示的就是「已掌握」那一档）。 */
  get isCorrect(): boolean {
    return answerIsCorrect(this.flow);
  }

  /** 屏上是不是「刚入池的新题预告」。 */
  get isPreviewingNewQuestion(): boolean {
    return this.flow.kind === "preview";
  }

  /** 队首的新题（预告态就是屏上那道）。 */
  get currentNewQuestion(): Question | null {
    return nextQueuedOf(this.flow);
  }

  /**
   * 屏上有没有**用户已经投入过**的东西（同步要覆盖本地前的唯一判据）。
   *
   * 不是"屏上有题"：刚打开应用、还没作答时换一道题并不会打断任何人。
   * 判据是有没有**未保存的投入**：
   *   - 已经判分（答案页）：用户正在看结果；
   *   - 选过选项 / 填过空：草稿还没提交。
   * 换题、覆盖进度会把这些抹掉，所以这时才需要问一句。
   */
  get hasWorkInProgress(): boolean {
    if (this.flow.kind === "judged" || this.flow.kind === "retrying")
      return true;
    if (this.selectedAnswers.length > 0) return true;
    return this.blankAnswerInputs.some((value) => value.trim().length > 0);
  }

  get autoSubmitOnSelection(): boolean {
    return this.appState.settings.autoSubmitOnSelection;
  }

  /** 当前屏上所处的显式状态机阶段。 */
  get flowKind(): QuizFlow["kind"] {
    return this.flow.kind;
  }

  /**
   * 当前判分页是否需要先清空重填（填空题答错且开启了「填空答错后需重写」）。
   *
   * 按钮文案（`继续` vs `下一题`）与 `advanceQuestionFlow()` 共用这一个判据，
   * 保证界面展示与按键 / 点击行为完全一致。
   */
  get needsBlankRetry(): boolean {
    return (
      this.flow.kind === "judged" &&
      !this.flow.correct &&
      this.flow.question.type === "blank" &&
      this.appState.settings.retryBlankOnWrong
    );
  }

  /**
   * 底部主按钮左侧的次级辅助动作（单一真相源）：
   * - 首次判错且持有判分前快照 → `treat-as-correct`（回滚并按答对重算）；
   * - 填空重写流程（重写输入页 `retrying`，或重填再次答错/恢复后的判分页）→ `skip-retry`（直接跳过重写进入下一题）；
   * - 其余情况 → `none`。
   */
  get secondaryAction(): QuizSecondaryAction {
    switch (this.flow.kind) {
      case "empty":
      case "asking":
      case "preview":
        return "none";
      case "retrying":
        return "skip-retry";
      case "judged":
        if (this.flow.correct) return "none";
        if (rewindOf(this.flow) !== null) return "treat-as-correct";
        if (this.needsBlankRetry) return "skip-retry";
        return "none";
    }
  }

  /** 「视作正确」当前是否可用（仅首次判错且持有判分前快照）。 */
  get canTreatAsCorrect(): boolean {
    return this.secondaryAction === "treat-as-correct";
  }

  constructor(
    bank: QuizBank,
    deps: QuizSessionDeps,
    globalSettingsRef: GlobalSettingsStore = globalSettingsStore,
  ) {
    super(deps, globalSettingsRef);
    this.bank = bank;
    this.questions = bank.questions;
    this.bankId = bank.id;
    this.appState = loadRuntimeState(this.questions, this.bankId);
  }

  /**
   * 同一题库被原地编辑 / 重命名（或云同步更新了题目）→ 就地同步会话与运行时状态，
   * 避免整棵视图重建（保持总览弹窗等 UI 状态不中断）。
   */
  updateBank(nextBank: QuizBank): void {
    if (nextBank.id !== this.bankId) return;
    if (
      nextBank.questions === this.questions &&
      nextBank.name === this.bank.name
    ) {
      return;
    }

    const questionsChanged = !sameQuestions(this.questions, nextBank.questions);
    this.bank = nextBank;
    if (!questionsChanged) {
      this.questions = nextBank.questions;
      return;
    }

    this.questions = nextBank.questions;
    const plan = reconcileQuizBankUpdate(
      this.questions,
      this.currentQuestion,
      this.appState,
      this.flow,
    );
    this.appState = plan.appState;

    switch (plan.kind) {
      case "select-next":
        this.selectNext();
        return;
      case "save-only":
        this.save();
        return;
      case "update-flow": {
        this.flow = plan.flow;
        const current = questionOf(plan.flow);
        if (current) {
          const refreshedOptions = restoreShuffledOptions(
            current,
            this.shuffledOptions.map((opt) => opt.originalIndex),
          );
          this.shuffledOptions =
            refreshedOptions ?? buildShuffledOptions(current);
        }
        this.save();
        return;
      }
      case "reset-current":
        this.flow =
          plan.phase === "retrying"
            ? askRetrying(plan.question, plan.queued)
            : ask(plan.question, plan.queued);
        this.presentationSeq += 1;
        this.questionShownAt = Date.now();
        this.shuffledOptions = plan.shuffledOptions;
        this.selectedAnswers = [];
        this.blankAnswerInputs = plan.blankAnswerInputs;
        this.resetCopyQuestionStatus();
        this.persistQuizSession({ phase: plan.phase });
        this.save();
        this.focusBlankInputIfNeeded();
        return;
    }
  }

  private get isOnAllMasteredPage(): boolean {
    return this.flow.kind === "empty" && this.allMastered;
  }

  private syncCompletionSound(silent: boolean): void {
    const completed = this.isOnAllMasteredPage;
    if (!completed) {
      this.completionSoundPlayed = false;
      return;
    }
    if (!this.completionSoundPlayed && !silent) {
      appSound.play("round-complete");
    }
    this.completionSoundPlayed = true;
  }

  /**
   * 盘上那份被外部改写（同步拉取 / 合并 / 导入覆盖）时，直接以盘上为准重读。
   *
   * 是否打断当前作答由云同步的 `SyncPromptDialog` 统一把关；这里按盘上最新状态
   * 重建答题流：原题仍在活动池则原地恢复，否则切到下一道有效题目（全部掌握则
   * 进入完成态）。
   */
  reloadFromStorage(): void {
    this.runReload(() => {
      // 先同步拉取盘上最新题表，避免 storageBus 同步通知跑在 Svelte $effect 之前时
      // 拿旧题表把新题或改名题的进度裁掉。
      const diskQuestions = loadStoredQuestions<Question>(this.bankId);
      if (diskQuestions !== null) {
        this.questions = diskQuestions;
      }
      const next = fillActivePool(
        loadRuntimeState(this.questions, this.bankId),
      );
      this.appState = next;
      this.flow = resetFlow();
      this.pendingFilterType = null;
      if (!this.restoreQuizSession()) {
        this.selectNext({ silentCompletion: true });
      } else {
        this.syncCompletionSound(true);
      }
    });
  }

  // ── ProgressSessionBase 的三个挂钩 ──────────────────────────────────

  protected get sessionQuestions(): readonly Question[] {
    return this.questions;
  }

  protected get sessionState(): RuntimeState {
    return this.appState;
  }

  protected get sessionMode(): "quiz" {
    return "quiz";
  }

  // ────────────────────────────────────────────────────────────────
  // 答题流
  // ────────────────────────────────────────────────────────────────

  /** 入口：补齐活动池 + 恢复上次停在哪（没有就选第一道，只读挂载不写盘，避免误触发云同步） */
  initialize(): void {
    this.flow = resetFlow();
    this.appState = fillActivePool(this.appState);
    if (this.restoreQuizSession({ persistShown: false })) {
      this.syncCompletionSound(true);
      return;
    }
    this.selectNext({ silentCompletion: true, persist: false });
  }

  /**
   * 选下一题，重置作答草稿。
   *
   * **待提示队列在这里清空**：出下一题意味着「新题预告」这件事结束了；
   * 队列只在同一次判分与它之后的那次推进之间有效。
   */
  selectNext(
    options: { silentCompletion?: boolean; persist?: boolean } = {},
  ): void {
    const next = selectNextFromPool(
      this.questions,
      this.appState,
      this.lastAskedId ?? undefined,
    );

    this.flow = next ? ask(next) : resetFlow();
    this.lastAskedId = next?.id ?? null;
    this.presentationSeq += 1;
    this.questionShownAt = next ? Date.now() : -Infinity;
    this.markCurrentQuestionAsShown({ persist: false });

    this.shuffledOptions = next ? buildShuffledOptions(next) : [];
    this.selectedAnswers = [];
    this.blankAnswerInputs = emptyBlankInputs(next);

    this.resetCopyQuestionStatus();
    // 屏上停的是哪一道、答到哪一步，也是会话的一部分：刷新 / 换设备要能恢复。
    // `next === null`（空题库 / 全掌握）时清掉，别留一条指向不存在的记录。
    if (next) this.persistQuizSession({ phase: "asking" });
    else this.clearQuizSession();
    this.syncCompletionSound(options.silentCompletion === true);
    if (options.persist !== false) {
      this.save();
    }
    this.focusBlankInputIfNeeded();
  }

  /** 题目刚展示后的短暂防误触窗口（视觉不变，仅在提交入口拦截） */
  isSubmitCoolingDown(): boolean {
    return Date.now() - this.questionShownAt < SUBMIT_COOLDOWN_MS;
  }

  /** 提交当前作答 */
  submit(): void {
    // 只有「出题中」或「订正重填中」才收提交：预告态 / 判分后重复提交都是空操作
    if (this.flow.kind !== "asking" && this.flow.kind !== "retrying") return;
    const isRetry = this.flow.kind === "retrying";
    const question = this.flow.question;
    if (
      !canSubmitCurrentAnswer(
        question,
        this.selectedAnswers,
        this.blankAnswerInputs,
      )
    ) {
      return;
    }

    const nextIsCorrect = evaluateAnswer(
      question,
      this.selectedAnswers,
      this.blankAnswerInputs,
    );

    if (isRetry) {
      // 订正提交：首次答错已结算进算法，这里只判对错，不重复改进度也不提供「视作正确」
      this.flow = judge(this.flow, nextIsCorrect, null);
      this.deps.flash(nextIsCorrect ? "correct" : "wrong");
      appSound.play(nextIsCorrect ? "answer-correct" : "answer-wrong");
      this.persistQuizSession({ phase: "judged", correct: nextIsCorrect });
      this.save();

      if (nextIsCorrect && this.appState.settings.autoNextOnCorrect) {
        this.advanceQuestionFlow();
      }
      return;
    }

    // 快照要在改 appState **之前**取：「视作正确」以它为起点重算
    this.flow = judge(this.flow, nextIsCorrect, this.appState);
    this.deps.flash(nextIsCorrect ? "correct" : "wrong");
    appSound.play(nextIsCorrect ? "answer-correct" : "answer-wrong");
    const poolIdsBeforeAnswer = this.activePoolIdSet();
    this.appState = applyAnswer(this.appState, question.id, nextIsCorrect);
    this.enqueueNewlyPooled(poolIdsBeforeAnswer);
    // 判分页也要能恢复：只存「对错」，判分前快照不落盘（见 `restoreQuizSession`）
    this.persistQuizSession({ phase: "judged", correct: nextIsCorrect });
    this.save();

    if (nextIsCorrect && this.appState.settings.autoNextOnCorrect) {
      this.advanceQuestionFlow();
    }
  }

  /**
   * 「当作正确」：把上次 submit 时记下的快照当起点，以 isCorrect=true 重新走 applyAnswer。
   */
  treatLastAnswerAsCorrect(): void {
    const question = this.currentQuestion;
    if (this.secondaryAction !== "treat-as-correct" || !question) return;

    const rewind = rewindOf(this.flow);
    if (!rewind) return;
    const poolIdsBeforeRewind = this.activePoolIdSet();
    this.appState = rewindAnswerAndApplyCorrect(
      this.appState,
      rewind,
      question.id,
    );
    this.enqueueNewlyPooled(poolIdsBeforeRewind);
    this.flow = markCorrect(this.flow);
    this.persistQuizSession({ phase: "judged", correct: true });
    this.save();
    this.deps.flash("correct");
    appSound.play("answer-correct");
  }

  /**
   * 执行当前次级辅助动作（按钮与快捷键共用同一出口）。
   */
  runSecondaryAction(): void {
    switch (this.secondaryAction) {
      case "none":
        return;
      case "treat-as-correct":
        this.treatLastAnswerAsCorrect();
        return;
      case "skip-retry":
        this.skipBlankRetry();
        return;
    }
  }

  /**
   * 把任意一道题标为已掌握（顶部 indicator / 总览）。
   * 如果掌握的就是屏上这一道，自动进入下一步流程（必要时先展示新题预览）。
   */
  markAsMastered(questionId: string): void {
    this.commitMasterQuestions([questionId]);
  }

  /**
   * 批量把多道题标为已掌握（总览批量标熟）。
   * 仅在至少新增一道已掌握题目时播放一次完成音，且若当前题也在其中则自动推进。
   */
  masterQuestions(ids: readonly string[]): void {
    this.commitMasterQuestions(ids);
  }

  /**
   * 取消单道题的已掌握状态，让其重新回到待学队列。
   */
  unmasterQuestion(questionId: string): void {
    this.unmasterQuestions([questionId]);
  }

  /**
   * 批量取消多道题的已掌握状态（总览批量重学）。
   * 同步清理 `masteredIds` 与 `masteredMistakes`（以及池内已学进度），
   * 并补齐活动池；若此前停留在全部掌握页面则自动切到下一题。
   */
  unmasterQuestions(ids: readonly string[]): void {
    const wasEmpty = this.flow.kind === "empty";
    const affectsCurrent =
      this.flow.kind !== "preview" &&
      this.currentQuestion !== null &&
      ids.includes(this.currentQuestion.id);

    const result = applyUnmasterQuestions(this.appState, this.questions, ids);
    if (!result.changed) return;

    this.appState = result.state;
    if (affectsCurrent || (wasEmpty && this.appState.activePool.length > 0)) {
      this.selectNext({ silentCompletion: true });
      return;
    }
    this.save();
  }

  /** 顶部 indicator 双击：掌握当前题 */
  markCurrentAsMastered(): void {
    if (!this.currentQuestion) return;
    this.markAsMastered(this.currentQuestion.id);
  }

  markPreviewQuestionAsMastered(): void {
    if (this.flow.kind !== "preview") return;
    this.commitMasterQuestions([this.flow.queued[0].id]);
  }

  // ────────────────────────────────────────────────────────────────
  // 设置 / 状态变更
  // ────────────────────────────────────────────────────────────────

  setFilter(type: QuestionType | "all"): boolean {
    if (this.appState.filterType === type) return true;

    if (hasShownActivePoolOutsideFilter(this.questions, this.appState, type)) {
      this.pendingFilterType = type;
      return false;
    }

    this.applyFilterChange(type, "keep-shown");
    return true;
  }

  cancelPendingFilterChange(): void {
    this.pendingFilterType = null;
  }

  confirmPendingFilterChange(
    activePoolPolicy: FilterChangeActivePoolPolicy,
  ): void {
    if (!this.pendingFilterType) return;
    this.applyFilterChange(this.pendingFilterType, activePoolPolicy);
  }

  private applyFilterChange(
    type: QuestionType | "all",
    activePoolPolicy: FilterChangeActivePoolPolicy,
  ): void {
    this.pendingFilterType = null;
    this.flow = resetFlow();
    this.appState = rebuildRuntimeStateForFilterChange(
      this.questions,
      this.appState,
      type,
      activePoolPolicy,
    );
    this.appState = fillActivePool(this.appState);
    this.selectNext();
  }

  reset(): void {
    this.completionSoundPlayed = false;
    this.appState = createResetRuntimeState(this.questions, this.bankId);
    this.initialize();
    this.save();
    void syncEngine.flush();
    appSound.play("progress-reset");
  }

  // ── 模式内 UI 开关（全局设置开关在基类） ────────────────────────────

  toggleProgressFocus(): void {
    if (this.stats.learning === 0) return;
    this.appState.ui.progressFocused = !this.appState.ui.progressFocused;
    this.save();
  }

  togglePool(): void {
    this.appState.ui.showPool = !this.appState.ui.showPool;
    this.save();
    appSound.play(this.appState.ui.showPool ? "pool-expand" : "pool-collapse");
  }

  /**
   * 直接设定活动池的开合（`togglePool` 的幂等版）。
   *
   * 窄版面的池子是个抽屉，关闭的途径有好几条（下滑 / 点遮罩 / 点关闭按钮），
   * 它们都只知道「现在该关」，不该关心「现在是不是开着」——所以给一个设定值的
   * 入口，而不是逼调用方去 toggle。宽版面的那一列仍然走 `togglePool`。
   */
  setPoolOpen(open: boolean): void {
    if (this.appState.ui.showPool === open) return;
    this.appState.ui.showPool = open;
    this.save();
    // 抽屉自己的关闭途径（下滑 / 遮罩 / Esc）也走这里，所以收起音自动一致
    appSound.play(open ? "pool-expand" : "pool-collapse");
  }

  /**
   * 有新题入池：排进「待提示」队列（答题流的 `enqueue` 转移）。
   *
   * 正常路径由 `enqueueNewlyPooled` 在判分 / 标熟之后调用；单独公开是因为
   * 它是这台机器的一条正式转移（测试也用它摆出「答完这一题、池子里又进来一道」
   * 的画面，而不是去写内部字段）。
   */
  queueNewQuestions(questions: readonly Question[]): void {
    this.flow = enqueue(this.flow, questions);
  }

  /**
   * 下一题（或填空答错需重写时进入订正重填）。
   *
   * 机器自己转得动就转（判分 → 订正 / 预告 → 下一张预告 / 判分 → 预告），
   * 转不动（队列空了）才回到题库出题。
   */
  advanceQuestionFlow(): void {
    if (this.needsBlankRetry) {
      this.startBlankRetry();
      return;
    }
    this.advanceToNext();
  }

  /** 跳过当前填空订正重填（重写输入页或重填再错判分页），直接进入下一题（不改动首次答错已结算的进度）。 */
  skipBlankRetry(): void {
    if (this.secondaryAction !== "skip-retry") return;
    appSound.play("next-question");
    this.advanceToNext();
  }

  private startBlankRetry(): void {
    const next = retry(this.flow);
    if (next.kind !== "retrying") return;
    this.flow = next;
    this.questionShownAt = Date.now();
    this.blankAnswerInputs = emptyBlankInputs(next.question);
    this.resetCopyQuestionStatus();
    this.persistQuizSession({ phase: "retrying" });
    this.save();
    this.focusBlankInputIfNeeded();
  }

  private advanceToNext(): void {
    const next = advance(this.flow);
    if (next !== null) {
      this.flow = next;
      this.resetCopyQuestionStatus();
      // 屏上换成了「新题预告」：那不是「停在某道题等作答」，会话记录清掉
      this.clearQuizSession();
      this.save();
      return;
    }
    this.selectNext();
  }

  async copyCurrentQuestion(
    options: CopyQuestionOptions = {},
    pattern?: QuestionCopyPattern,
  ): Promise<CopyQuestionResult> {
    if (!this.currentQuestion || !this.currentTypeDef) return "unavailable";

    return this.copyToClipboard(
      this.currentQuestion,
      this.currentTypeDef,
      this.getCurrentQuestionCopyContext(),
      options,
      pattern ?? this.getCurrentQuestionCopyPattern(),
      true,
    );
  }

  async copyPreviewQuestion(
    options: CopyQuestionOptions = {},
    pattern: QuestionCopyPattern = QuestionCopyPattern.QuestionWithAnswer,
  ): Promise<CopyQuestionResult> {
    const question = this.currentNewQuestion;
    if (!question) return "unavailable";

    const typeDef = QUESTION_TYPES_LOGIC[question.type];
    if (!typeDef) return "unavailable";

    return this.copyToClipboard(
      question,
      typeDef,
      EMPTY_COPY_CONTEXT,
      options,
      pattern,
      true,
    );
  }

  /** 算法相关设置变更：钳值、重 reconcile 活动池 */
  handleAlgorithmChange(): void {
    const prevKind = this.flow.kind;
    const prevPreviewHeadId =
      this.flow.kind === "preview" ? this.flow.queued[0].id : null;
    const protectedIds = new Set(queuedOf(this.flow).map((q) => q.id));

    const reconcileResult = reconcileAfterSettingsChange(
      this.questions,
      this.appState,
      this.currentQuestion?.id,
      protectedIds.size > 0 ? { protectedIds } : undefined,
    );
    this.appState = reconcileResult.state;
    this.flow = retainQueuedIds(this.flow, this.activePoolIdSet());
    this.saveSettingsChange();

    switch (this.flow.kind) {
      case "empty":
        if (prevKind === "preview") {
          this.resetCopyQuestionStatus();
          this.selectNext();
        }
        return;
      case "judged":
        // 判分页可能展示刚掌握的题（已不在活动池），保持反馈页与剩余有效预告队列
        return;
      case "preview":
        if (this.flow.queued[0].id !== prevPreviewHeadId) {
          this.resetCopyQuestionStatus();
          this.clearQuizSession();
          this.save();
        }
        return;
      case "asking":
      case "retrying":
        if (reconcileResult.shouldSelectNext) {
          this.advanceToNext();
        }
        return;
    }
  }

  /** 按库偏好变更（如 notifyNewQuestionInPool）：持久化当前题库与默认模板 */
  handlePreferenceChange(): void {
    this.saveSettingsChange();
  }

  // ────────────────────────────────────────────────────────────────
  // 导入导出
  // ────────────────────────────────────────────────────────────────

  applyImportedState(newState: StoredState): void {
    this.flow = resetFlow();
    const stateWithPending: RuntimeState = {
      ...newState,
      masteredMistakes: newState.masteredMistakes ?? {},
      settings: sanitizeBankSettings(newState.settings),
      pendingIds: [],
      // 导入是「整段覆盖」：盖一个戳，别让云端的旧进度在下次同步时并集回来
      resetRev: nextRev(this.appState.resetRev ?? 0),
    };
    this.appState = fillActivePool(
      rebuildRuntimeState(
        this.questions,
        stateWithPending,
        newState.filterType,
      ),
    );
    this.selectNext({ silentCompletion: true });
  }

  // 导入导出（exportProgress / startImport / commitImport）在基类里，
  // 这里只需要 `applyImportedState`：把备份变成刷题流的运行时状态。

  // ────────────────────────────────────────────────────────────────
  // 内部
  // ────────────────────────────────────────────────────────────────

  private save(options: { updateDefaultSettings?: boolean } = {}): void {
    // 正在从盘上重读：盘上那份就是要写的东西，这时再写会把刚同步下来的
    // 合并结果覆盖掉（`reloadFromStorage` 里会走到 `selectNext()`）。
    if (this.isReloading) return;
    saveState(this.bankId, this.appState, {
      updateDefaultSettings: options.updateDefaultSettings === true,
    });
  }

  private saveSettingsChange(): void {
    this.save({ updateDefaultSettings: true });
  }

  private commitMasterQuestions(ids: readonly string[]): void {
    const result = applyMasterQuestions(this.appState, this.questions, ids);
    if (result.newlyMastered.length === 0) return;

    const prevPreviewHeadId =
      this.flow.kind === "preview" ? this.flow.queued[0].id : null;
    const wasPreview = prevPreviewHeadId !== null;
    const masteredSet = new Set(result.newlyMastered);

    this.appState = result.state;
    if (result.newlyPooled.length > 0) {
      this.flow = enqueue(this.flow, result.newlyPooled);
    }
    this.flow = dropQueuedIds(this.flow, masteredSet);
    this.save();
    appSound.play("question-mastered");

    if (wasPreview) {
      if (this.flow.kind === "empty") {
        this.resetCopyQuestionStatus();
        this.selectNext();
        return;
      }
      if (
        this.flow.kind === "preview" &&
        this.flow.queued[0].id !== prevPreviewHeadId
      ) {
        this.resetCopyQuestionStatus();
        this.clearQuizSession();
        this.save();
      }
      return;
    }

    if (this.currentQuestion && masteredSet.has(this.currentQuestion.id)) {
      this.advanceToNext();
    }
  }

  // ────────────────────────────────────────────────────────────────
  // 屏上会话（刷新 / 换设备后接着答）
  // ────────────────────────────────────────────────────────────────

  /**
   * 恢复「屏上停在哪」。
   *
   * 返回 `false` 就正常出题（没有会话 / 那道题已经不在池子里 / 题库改过了）。
   */
  private restoreQuizSession(
    options: { persistShown?: boolean } = {},
  ): boolean {
    const restored = resolveRestoredQuizSession(
      this.appState.quizSession,
      this.questions,
      this.appState.activePool,
    );
    if (!restored) return false;

    this.lastAskedId = restored.lastAskedId;
    this.presentationSeq += 1;
    this.questionShownAt = Date.now();
    this.shuffledOptions = restored.shuffledOptions;
    this.selectedAnswers = restored.selectedAnswers;
    this.blankAnswerInputs = restored.blankAnswerInputs;
    this.flow = restored.flow;

    // 必须在 `this.flow` 赋值之后标记已展示，否则 `this.currentQuestion` 仍为 null
    this.markCurrentQuestionAsShown({ persist: options.persistShown });
    this.resetCopyQuestionStatus();
    this.focusBlankInputIfNeeded();
    return true;
  }

  /** 把「屏上停在哪」写进 `appState`（下一次 `save()` 会带出去）。 */
  private persistQuizSession(patch: {
    phase: "asking" | "retrying" | "judged";
    correct?: boolean;
  }): void {
    const question = this.currentQuestion;
    if (!question) {
      this.clearQuizSession();
      return;
    }
    const rev = nextRev(this.appState.quizSession?.rev ?? 0);
    this.appState = {
      ...this.appState,
      quizSession: createQuizSession({
        currentId: question.id,
        phase: patch.phase,
        correct: patch.correct,
        selectedAnswers: this.selectedAnswers,
        blankAnswerInputs: this.blankAnswerInputs,
        optionOrder: this.shuffledOptions.map((opt) => opt.originalIndex),
        lastAskedId: this.lastAskedId,
        rev,
      }),
    };
  }

  /**
   * 清掉屏上会话。
   *
   * 有两个调用场景：屏上换成了「新题预告」（那是展示，不是等作答）、
   * 以及题目没了。**不要**在 `exitSession` 这类「只是离开页面」的地方清——
   * 刷新后要能回到同一道题，靠的就是它还在盘上。
   */
  private clearQuizSession(): void {
    if (this.appState.quizSession === undefined) return;
    this.appState = { ...this.appState, quizSession: undefined };
  }

  private getCurrentQuestionCopyContext(): QuestionCopyContext {
    return {
      shuffledOptions: this.shuffledOptions,
      selectedAnswers: this.selectedAnswers,
      blankAnswerInputs: this.blankAnswerInputs,
    };
  }

  private getCurrentQuestionCopyPattern(): QuestionCopyPattern {
    if (!this.showResult) return QuestionCopyPattern.QuestionOnly;
    return this.isCorrect
      ? QuestionCopyPattern.QuestionWithAnswer
      : QuestionCopyPattern.QuestionWithMyAnswerAndAnswer;
  }

  private markCurrentQuestionAsShown(
    options: { persist?: boolean } = {},
  ): void {
    if (!this.currentQuestion) return;

    const { state, changed } = markQuestionShownInPool(
      this.appState,
      this.currentQuestion.id,
    );
    if (!changed) return;
    this.appState = state;
    if (options.persist !== false) this.save();
  }

  /** 活动池里当前的题目 id 集合，用于 diff 出新入池的题。 */
  private activePoolIdSet(): Set<string> {
    return new Set(this.appState.activePool.map((item) => item.id));
  }

  /**
   * 对比一次状态变迁前后的活动池，把新进入的题目按 settings 入队提示。
   * 仅答题流（submit / 当作正确 / 掌握）调用，启动与批量填充不触发。
   */
  private enqueueNewlyPooled(previousIds: Set<string>): void {
    const added = diffNewlyPooledQuestions(
      previousIds,
      this.appState.activePool,
      this.questions,
      this.appState.settings.notifyNewQuestionInPool,
    );
    if (added.length > 0) this.flow = enqueue(this.flow, added);
  }

  /**
   * 聚焦填空题里「该接着填的那一空」。
   *
   * 按 `blankAnswerInputs`（作答草稿的唯一真相）挑**第一个还没填**的空：
   * 新出题时全空 → 第 1 空；刷新 / 换设备恢复时前几空已填过 → 接着填下一个。
   * 全填完了（例如恢复回判分前的那一屏）就回落到第 1 空。
   */
  private focusBlankInputIfNeeded(): void {
    if (this.currentQuestion?.type !== "blank") return;

    const firstEmpty = this.blankAnswerInputs.findIndex(
      (value) => value.trim().length === 0,
    );
    const target = firstEmpty === -1 ? 0 : firstEmpty;

    void tick().then(() => {
      // 有模态弹窗打开时不抢焦点（例如在总览/设置弹窗中触发重学、标熟或改题）
      if (
        document.querySelector(
          '[role="dialog"]:not([hidden]):not([aria-hidden="true"])',
        ) !== null
      ) {
        return;
      }
      /*
       * 换题过渡期间，旧题那一层还留在 DOM 里 100ms（见 `swapOut`），
       * 它的输入框也还匹配 `.blank-input`。剔掉被标了 `SWAP_LEAVING_ATTR`
       * 的那一层，剩下的按 DOM 顺序就是屏上这一层（与 `blankAnswerInputs` 同序）。
       */
      const inputs = [
        ...document.querySelectorAll<HTMLInputElement>(
          ".blank-input:not(:disabled)",
        ),
      ].filter((el) => el.closest(`[${SWAP_LEAVING_ATTR}]`) === null);
      (inputs[target] ?? inputs[0])?.focus();
    });
  }
}
