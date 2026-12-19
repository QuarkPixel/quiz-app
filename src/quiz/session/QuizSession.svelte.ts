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
  shuffle,
  type FilterChangeActivePoolPolicy,
} from "@/features/quiz";
import { QUESTION_TYPES_LOGIC } from "../types/registry-logic";
import {
  QuestionCopyPattern,
  type QuestionCopyContext,
  type ShuffledOption,
} from "../types/types";
import { appSound } from "@/sound";
import { nextRev } from "@/lib/rev";
import { SWAP_LEAVING_ATTR } from "@/lib/transitions/swap";
import type {
  CopyQuestionOptions,
  CopyQuestionResult,
} from "@/quiz/session/types";
import {
  ProgressSessionBase,
  type SessionDeps,
} from "@/quiz/session/ProgressSessionBase.svelte";
import {
  EMPTY_QUIZ_FLOW,
  advance,
  answerIsCorrect,
  ask,
  enqueue,
  judge,
  markCorrect,
  nextQueuedOf,
  questionOf,
  resetFlow,
  retry,
  rewindOf,
  showsAnswer,
  type QuizFlow,
} from "./quizFlow";
import { createQuizSession } from "./quizSession";

/** 两个模式共用的 deps 形状，保留旧名字方便调用方按模式引用。 */
export type QuizSessionDeps = SessionDeps;

/**
 * 判分页「视作正确」按钮的可用模式：
 * - `none`：不可用（不渲染按钮）
 * - `rewind`：首次判错且有判分前快照 → 回滚并按答对重算算法
 * - `skip-retry`：填空重写模式下的判错（无快照）→ 不改算法进度，转到「回答正确」页（开启自动下一题时直接跳走）
 */
export type TreatAsCorrectMode = "none" | "rewind" | "skip-retry";

const EMPTY_COPY_CONTEXT: QuestionCopyContext = {
  shuffledOptions: [],
  selectedAnswers: [],
  blankAnswerInputs: [],
};

function emptyBlankInputs(question: Question | null): string[] {
  const answerCount =
    question?.type === "blank" && Array.isArray(question.answer)
      ? question.answer.length
      : 1;
  return Array(answerCount).fill("");
}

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
   * 正在从盘上重读（`reloadFromStorage`）。
   *
   * 重读过程中会走到 `selectNext()`，而它本来要 `save()`——那一刻内存还没稳定，
   * 写回去会把刚同步下来的合并结果盖掉。所以重读期间一律不写。
   */
  private isReloading = false;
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
    this.currentQuestion ? QUESTION_TYPES_LOGIC[this.currentQuestion.type] : null,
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
    if (this.flow.kind === "judged" || this.flow.kind === "retrying") return true;
    if (this.selectedAnswers.length > 0) return true;
    return this.blankAnswerInputs.some((value) => value.trim().length > 0);
  }

  get autoSubmitOnSelection(): boolean {
    return this.appState.settings.autoSubmitOnSelection;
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
   * 「视作正确」当前所处的模式：
   * - 首次判错且持有判分前快照 → `rewind`（回滚并按答对重算）；
   * - 填空重写模式下的判错（无快照）→ `skip-retry`（不改进度，转到「回答正确」页，开启自动下一题时直接下一题）；
   * - 其余情况（非判错态、或普通题刷新恢复后快照已丢）→ `none`。
   */
  get treatAsCorrectMode(): TreatAsCorrectMode {
    if (this.flow.kind !== "judged" || this.flow.correct) return "none";
    if (rewindOf(this.flow) !== null) return "rewind";
    if (this.needsBlankRetry) return "skip-retry";
    return "none";
  }

  /** 「视作正确」按钮现在是否可用。 */
  get canTreatAsCorrect(): boolean {
    return this.treatAsCorrectMode !== "none";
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

    const questionsChanged = nextBank.questions !== this.questions;
    this.bank = nextBank;
    if (!questionsChanged) return;

    this.questions = nextBank.questions;
    const prevCurrent = this.currentQuestion;
    this.appState = fillActivePool(
      rebuildRuntimeState(
        this.questions,
        this.appState,
        this.appState.filterType,
      ),
    );

    if (this.flow.kind === "empty") {
      if (this.appState.activePool.length > 0) {
        this.selectNext();
      } else {
        this.save();
      }
      return;
    }

    const updated = prevCurrent
      ? this.questions.find((q) => q.id === prevCurrent.id)
      : undefined;
    const stillInPool =
      updated !== undefined &&
      this.appState.activePool.some((item) => item.id === updated.id);

    if (!updated || !stillInPool) {
      this.selectNext();
      return;
    }

    // 当前题被编辑过（内容/选项/答案变化）：按最新题目重新呈现在题干页
    if (JSON.stringify(updated) !== JSON.stringify(prevCurrent)) {
      this.flow = ask(updated);
      this.shuffledOptions = this.buildShuffledOptions(updated);
      this.selectedAnswers = [];
      this.blankAnswerInputs = emptyBlankInputs(updated);
      this.persistQuizSession({ phase: "asking" });
    }
    this.save();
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
    if (this.isReloading) return;
    this.isReloading = true;
    try {
      const next = fillActivePool(loadRuntimeState(this.questions, this.bankId));
      this.appState = next;
      this.flow = resetFlow();
      if (!this.restoreQuizSession()) {
        this.selectNext({ silentCompletion: true });
      } else {
        this.syncCompletionSound(true);
      }
    } finally {
      this.isReloading = false;
    }
  }

  // ── ProgressSessionBase 的三个挂钩 ──────────────────────────────────

  protected get sessionQuestions(): readonly Question[] {
    return this.questions;
  }

  protected get sessionState(): RuntimeState {
    return this.appState;
  }

  // ────────────────────────────────────────────────────────────────
  // 答题流
  // ────────────────────────────────────────────────────────────────

  /** 入口：补齐活动池 + 恢复上次停在哪（没有就选第一道） */
  initialize(): void {
    this.flow = resetFlow();
    this.appState = fillActivePool(this.appState);
    if (this.restoreQuizSession()) {
      this.syncCompletionSound(true);
      this.save();
      return;
    }
    this.selectNext({ silentCompletion: true });
  }

  /**
   * 选下一题，重置作答草稿。
   *
   * **待提示队列在这里清空**：出下一题意味着「新题预告」这件事结束了；
   * 队列只在同一次判分与它之后的那次推进之间有效。
   */
  selectNext(options: { silentCompletion?: boolean } = {}): void {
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

    this.shuffledOptions = next ? this.buildShuffledOptions(next) : [];
    this.selectedAnswers = [];
    this.blankAnswerInputs = emptyBlankInputs(next);

    this.resetCopyQuestionStatus();
    // 屏上停的是哪一道、答到哪一步，也是会话的一部分：刷新 / 换设备要能恢复。
    // `next === null`（空题库 / 全掌握）时清掉，别留一条指向不存在的记录。
    if (next) this.persistQuizSession({ phase: "asking" });
    else this.clearQuizSession();
    this.syncCompletionSound(options.silentCompletion === true);
    this.save();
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
   * 「当作正确」：
   * - `rewind`：把上次 submit 时记下的快照当起点，以 isCorrect=true 重新走 applyAnswer；
   * - `skip-retry`：填空重写模式下不回滚首次答错记录，只将本次判分转为「回答正确」页，
   *   由用户点「下一题」（开启「答对自动下一题」时自动推进）。
   */
  treatLastAnswerAsCorrect(): void {
    const mode = this.treatAsCorrectMode;
    const question = this.currentQuestion;
    if (mode === "none" || !question) return;

    if (mode === "skip-retry") {
      this.flow = markCorrect(this.flow);
      this.persistQuizSession({ phase: "judged", correct: true });
      this.save();
      this.deps.flash("correct");
      appSound.play("answer-correct");
      if (this.appState.settings.autoNextOnCorrect) {
        this.advanceQuestionFlow();
      }
      return;
    }

    const rewind = rewindOf(this.flow);
    if (!rewind) return;
    const poolIdsBeforeRewind = this.activePoolIdSet();
    this.appState = applyAnswer(rewind, question.id, true);
    this.enqueueNewlyPooled(poolIdsBeforeRewind);
    this.flow = markCorrect(this.flow);
    this.persistQuizSession({ phase: "judged", correct: true });
    this.save();
    this.deps.flash("correct");
    appSound.play("answer-correct");
  }

  /**
   * 把任意一道题标为已掌握（顶部 indicator / PoolPanel 双击）。
   * 如果掌握的就是屏上这一道，自动进入下一步流程（必要时先展示新题预览）。
   */
  markAsMastered(questionId: string): void {
    this.applyMastery(questionId);
    // 预告态不动流程：屏上是预告卡，推进由「我知道了」/「标熟」自己那条路走
    if (this.flow.kind !== "preview" && this.currentQuestion?.id === questionId) {
      this.advanceToNext();
    }
  }

  /**
   * 批量把多道题标为已掌握（总览批量标熟）。
   * 仅在至少新增一道已掌握题目时播放一次完成音，且若当前题也在其中则自动推进。
   */
  masterQuestions(ids: readonly string[]): void {
    const validIds = new Set(this.questions.map((q) => q.id));
    const uniqueTargets = [...new Set(ids)].filter((id) => validIds.has(id));
    if (uniqueTargets.length === 0) return;

    const masteredSet = new Set(this.appState.masteredIds);
    const newlyMastered = uniqueTargets.filter((id) => !masteredSet.has(id));
    if (newlyMastered.length === 0) return;

    const targetSet = new Set(newlyMastered);
    const poolIdsBeforeMastery = this.activePoolIdSet();
    const activeById = new Map(
      this.appState.activePool.map((item) => [item.id, item]),
    );
    const masteredMistakes = { ...this.appState.masteredMistakes };
    for (const id of newlyMastered) {
      masteredMistakes[id] =
        activeById.get(id)?.hasEverMistaken ??
        this.appState.masteredMistakes[id] ??
        false;
    }

    const nextState: RuntimeState = {
      ...this.appState,
      activePool: this.appState.activePool.filter(
        (item) => !targetSet.has(item.id),
      ),
      masteredIds: [...this.appState.masteredIds, ...newlyMastered],
      masteredMistakes,
      pendingIds: this.appState.pendingIds.filter((id) => !targetSet.has(id)),
    };
    this.appState = fillActivePool(nextState);
    this.enqueueNewlyPooled(poolIdsBeforeMastery);
    this.save();
    appSound.play("question-mastered");

    if (
      this.flow.kind !== "preview" &&
      this.currentQuestion &&
      targetSet.has(this.currentQuestion.id)
    ) {
      this.advanceToNext();
    }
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
    const validIds = new Set(this.questions.map((q) => q.id));
    const targetSet = new Set(ids.filter((id) => validIds.has(id)));
    if (targetSet.size === 0) return;

    const hadMastered = this.appState.masteredIds.some((id) =>
      targetSet.has(id),
    );
    const hadMistakes = [...targetSet].some((id) =>
      Object.prototype.hasOwnProperty.call(this.appState.masteredMistakes, id),
    );
    const hadActive = this.appState.activePool.some((item) =>
      targetSet.has(item.id),
    );
    if (!hadMastered && !hadMistakes && !hadActive) return;

    const wasEmpty = this.flow.kind === "empty";
    const affectsCurrent =
      this.flow.kind !== "preview" &&
      this.currentQuestion !== null &&
      targetSet.has(this.currentQuestion.id);
    const masteredMistakes = { ...this.appState.masteredMistakes };
    for (const id of targetSet) {
      delete masteredMistakes[id];
    }

    const nextState: RuntimeState = {
      ...this.appState,
      masteredIds: this.appState.masteredIds.filter((id) => !targetSet.has(id)),
      masteredMistakes,
      activePool: this.appState.activePool.filter(
        (item) => !targetSet.has(item.id),
      ),
      pendingIds: this.appState.pendingIds.filter((id) => !targetSet.has(id)),
    };
    this.appState = fillActivePool(
      rebuildRuntimeState(this.questions, nextState, this.appState.filterType),
    );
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
    this.applyMastery(this.flow.queued[0].id);

    const next = advance(this.flow);
    this.resetCopyQuestionStatus();
    if (next === null) {
      this.selectNext();
      return;
    }
    this.flow = next;
    if (next.kind === "retrying") {
      this.questionShownAt = Date.now();
    }
    // 屏上换成了下一张预告：它不是「停在这道题等作答」，会话记录清掉
    this.clearQuizSession();
    this.save();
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
    this.save();
    this.selectNext();
  }

  reset(): void {
    this.completionSoundPlayed = false;
    this.appState = createResetRuntimeState(this.questions, this.bankId);
    this.initialize();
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
    appSound.play(
      this.appState.ui.showPool ? "pool-expand" : "pool-collapse",
    );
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

  private startBlankRetry(): void {
    const next = retry(this.flow);
    if (next.kind !== "retrying") return;
    this.flow = next;
    if (next.kind === "retrying") {
      this.questionShownAt = Date.now();
    }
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
    if (next.kind === "retrying") {
      this.questionShownAt = Date.now();
    }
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

  /** 复制指定题目文本（用于列表等非当前题场景）。 */
  async copyQuestion(
    question: Question,
    options: CopyQuestionOptions = {},
    pattern: QuestionCopyPattern = QuestionCopyPattern.QuestionWithAnswer,
  ): Promise<CopyQuestionResult> {
    const typeDef = QUESTION_TYPES_LOGIC[question.type];
    if (!typeDef) return "unavailable";

    return this.copyToClipboard(
      question,
      typeDef,
      EMPTY_COPY_CONTEXT,
      options,
      pattern,
      false,
    );
  }

  /** 算法相关设置变更：钳值、重 reconcile 活动池 */
  handleAlgorithmChange(): void {
    const reconcileResult = reconcileAfterSettingsChange(
      this.questions,
      this.appState,
      this.currentQuestion?.id,
    );
    this.appState = reconcileResult.state;
    this.saveSettingsChange();
    if (reconcileResult.shouldSelectNext) {
      this.selectNext();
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
    this.appState = rebuildRuntimeState(
      this.questions,
      stateWithPending,
      newState.filterType,
    );
    this.save();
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

  /**
   * 把一道题标成已掌握（只改状态，不动答题流）。
   *
   * 「标熟」有三个入口（顶栏双击、活动池双击、总览列表、新题预告），
   * 它们对 `appState` 要做的事逐字相同，所以只有这一份实现；
   * 流程怎么走由各自的调用点决定（见 `markAsMastered` / `markPreviewQuestionAsMastered`）。
   */
  private applyMastery(questionId: string): void {
    const wasMastered = this.appState.masteredIds.includes(questionId);
    const poolIdsBeforeMastery = this.activePoolIdSet();
    const activeItem = this.appState.activePool.find(
      (item) => item.id === questionId,
    );
    const masteredMistakes = {
      ...this.appState.masteredMistakes,
      [questionId]:
        activeItem?.hasEverMistaken ??
        this.appState.masteredMistakes[questionId] ??
        false,
    };
    const nextState: RuntimeState = {
      ...this.appState,
      activePool: this.appState.activePool.filter(
        (item) => item.id !== questionId,
      ),
      masteredIds: this.appState.masteredIds.includes(questionId)
        ? [...this.appState.masteredIds]
        : [...this.appState.masteredIds, questionId],
      masteredMistakes,
      pendingIds: this.appState.pendingIds.filter((id) => id !== questionId),
    };
    this.appState = fillActivePool(nextState);
    this.enqueueNewlyPooled(poolIdsBeforeMastery);
    this.save();

    // 只在「真的从没掌握变成已掌握」时响：重复点同一道题不该再叠一声。
    if (!wasMastered) appSound.play("question-mastered");
  }

  // ────────────────────────────────────────────────────────────────
  // 屏上会话（刷新 / 换设备后接着答）
  // ────────────────────────────────────────────────────────────────

  /** 把题目选项摊成可作答的形状（`originalIndex` 记它在题库里的原位置）。 */
  private buildShuffledOptions(question: Question): ShuffledOption[] {
    if (!question.options) return [];
    return shuffle(
      question.options.map((opt, idx) => ({ ...opt, originalIndex: idx })),
    );
  }

  /**
   * 按存下来的顺序还原选项。
   *
   * 顺序必须**原样还原**：答案页要标「你选了哪个」，顺序变了就等于换了一道题。
   * 题库改过（数量对不上 / 下标越界 / 重复）时返回 `null`，由调用方重新打乱——
   * 顺序变了总比空着不能答好。
   */
  private restoreShuffledOptions(
    question: Question,
    order: readonly number[],
  ): ShuffledOption[] | null {
    if (!question.options) return [];
    if (order.length !== question.options.length) return null;

    const restored: ShuffledOption[] = [];
    const seen = new Set<number>();
    for (const originalIndex of order) {
      const option = question.options[originalIndex];
      if (option === undefined || seen.has(originalIndex)) return null;
      seen.add(originalIndex);
      restored.push({ ...option, originalIndex });
    }
    return restored;
  }

  /**
   * 恢复「屏上停在哪」。
   *
   * 返回 `false` 就正常出题（没有会话 / 那道题已经不在池子里 / 题库改过了）。
   *
   * `phase === "judged"` 时恢复答案页——但**判分前快照不落盘**（它是一整份
   * `RuntimeState`），所以恢复之后 `rewind` 是 `null`：「视作正确」既不会在
   * UI 上出现，`treatLastAnswerAsCorrect` 也是空操作。这是有意接受的代价。
   */
  private restoreQuizSession(): boolean {
    const session = this.appState.quizSession;
    if (!session) return false;
    const inPool = this.appState.activePool.some(
      (item) => item.id === session.currentId,
    );
    const question = this.questions.find((q) => q.id === session.currentId);
    if (!inPool || !question) return false;

    this.lastAskedId = session.lastAskedId ?? session.currentId;
    this.presentationSeq += 1;

    this.shuffledOptions =
      this.restoreShuffledOptions(question, session.optionOrder) ??
      this.buildShuffledOptions(question);
    this.selectedAnswers = [...session.selectedAnswers];
    const answerCount =
      question.type === "blank" && Array.isArray(question.answer)
        ? question.answer.length
        : 1;
    this.blankAnswerInputs = Array.from(
      { length: Math.max(answerCount, session.blankAnswerInputs.length) },
      (_, idx) => session.blankAnswerInputs[idx] ?? "",
    );

    this.flow =
      session.phase === "judged"
        ? {
            kind: "judged",
            question,
            correct: session.correct === true,
            rewind: null,
            queued: [],
          }
        : session.phase === "retrying" && question.type === "blank"
          ? {
              kind: "retrying",
              question,
              queued: [],
            }
          : ask(question);
    // 必须在 `this.flow` 赋值之后标记已展示，否则 `this.currentQuestion` 仍为 null
    this.markCurrentQuestionAsShown();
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

  private markCurrentQuestionAsShown(options: { persist?: boolean } = {}): void {
    if (!this.currentQuestion) return;

    const itemIndex = this.appState.activePool.findIndex(
      (item) => item.id === this.currentQuestion?.id,
    );
    const item = this.appState.activePool[itemIndex];
    if (!item || item.hasBeenShown) return;

    const activePool = [...this.appState.activePool];
    activePool[itemIndex] = {
      ...item,
      hasBeenShown: true,
      rev: nextRev(item.rev ?? 0),
    };
    this.appState = { ...this.appState, activePool };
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
    if (!this.appState.settings.notifyNewQuestionInPool) return;

    const questionsById = new Map(this.questions.map((q) => [q.id, q]));
    const added = this.appState.activePool
      .filter((item) => !previousIds.has(item.id))
      .map((item) => questionsById.get(item.id))
      .filter((q): q is Question => q !== undefined);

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
