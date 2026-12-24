/**
 * MemorySession：记忆模式的会话层。
 *
 * 与刷题模式的 `QuizSession` 是同一套骨架：
 *   - 题目是标准 `Question`（`type: "memory"`，见 `src/quiz/types/memory/`）
 *   - 进度存在共享的 `RuntimeState` 里：`activePool` = 当前这批 / 到期队列，
 *     `masteredIds` = 已掌握（毕业），`memory.progress` = 每道题的复习阶梯
 *   - 按库设置复用 `BankSettings`（`correctStreakToMaster` = 连对次数、
 *     `selectionMode` = 顺序 / 随机）；学习池大小与本轮目标共用
 *     `MemoryBankSettings.roundTarget`，不再单独配置活动池大小，
 *     记忆模式自己的复习阶梯设置放在 `state.memory.settings`（MemoryBankSettings）
 *
 * 这样一来 `ProgressBar` / `QuestionArea` / `StreakIndicator` / `ReviewView`
 * 这些刷题模式的 UI 都能直接套用，只有「对错」的含义不同：
 *   - 学习流：知道 = 对，忘记 = 错（连对到门槛就毕业进入复习）
 *   - 复习流：知道 = 对，忘记 = 错（对 → 阶梯 +1，错 → 阶梯归零）
 *
 * ── 三份状态，各有各的主人 ──────────────────────────────────────────────────
 *
 * 这个类里有三种生命周期完全不同的状态，以前它们都是平行的字段，谁也说不清
 * 哪个该跟谁一起清：
 *
 *   1. **题库级（落盘）**：`appState`（进度 / 设置 / 活动池）+ `round`
 *      （学习轮：目标、这一批、已掌握）。退出会话、去复习、刷新页面都留着。
 *   2. **会话级（`this.flow`）**：正在跑哪一档、队列、屏上那张卡与它的作答阶段。
 *      见 `@/features/memory/flow`——**所有转移都走那里的纯函数**，
 *      对外只留只读 getter（`run` / `currentQuestion` / `showResult` / …）。
 *   3. **表单级**：`selectedAnswers`（用户刚点的自评）。换卡时清空。
 *
 * 复习轮的记账（进度条两个数、本轮连对目标、本轮降级过谁）长在 `flow` 的
 * 「复习」这一支上——它们只在复习时有意义，不再是一堆平时恒为空、
 * 复习时才有人读的平行字段。
 *
 * ── 「一轮」只有一份真相 ────────────────────────────────────────────────────
 *
 * 学习轮的全部状态装在 `this.round`（`MemoryRoundState`）里：目标、这一批、
 * 已掌握。**池子不再是第二份真相**——`activePool` 由 `syncPoolToRound()` 从
 * `round.cardIds - round.masteredIds` 重建（复习轮借用 `activePool` 当到期队列，
 * 回到学习时重建一次就恢复，不再需要 `learningPool` 那个暂存位）。
 *
 * 于是「结束本轮」「学完一轮」「开新一轮」「题库被改」都只做一件事：
 * **动这个对象**（或者把它清成 `null`）。没有第二、第三份计数需要同步清零，
 * 也就没有「漏清一个字段 → 下一轮学到一半突然结束」这种 bug 的土壤。
 * 模型的规矩（目标 ≤ 这一批的数量等）见 `@/features/memory/round`。
 */

import type {
  MemoryBankSettings,
  MemoryLearningSession,
  MemoryProgress,
  MemoryProgressMap,
  MemoryQuestion,
  MemoryReviewSession,
  MemoryRoundState,
  MemorySessionsState,
  MemoryStoredState,
  Question,
  RuntimeState,
  StoredState,
} from "@/types";
import type { MemoryBank } from "@/source/types";
import {
  advanceReview,
  createReviewProgress,
  graduateDaysForSettings,
  type MemoryReviewIntervalPreviews,
} from "@/features/memory/algorithm";
import { applyMemoryAnswerTransition } from "@/features/memory/answer";
import { dayKeyOf } from "@/features/memory/day";
import {
  buildMemoryPoolSnapshot,
  type MemoryPoolSnapshot,
} from "@/features/memory/pool";
import {
  addMemoryRoundCards,
  createMemoryRound,
  isMemoryRoundComplete,
  isMemoryRoundUntouched,
  markMemoryRoundAnswered,
  markMemoryRoundMastered,
  memoryRoundRemaining,
  pruneMemoryRound,
} from "@/features/memory/round";
import {
  filterReviewFields,
  removeCardFromReviewSession,
} from "@/features/memory/session";
import {
  IDLE_FLOW,
  addReviewed,
  addTouched,
  answerCard,
  appendQueue,
  cardIdOf,
  clearReviewStreak,
  clearReviewTarget,
  dropFromQueue,
  dropQueueHead,
  finishRun,
  isAnswered,
  queueOf,
  patchReview,
  pickNextLearningQueue,
  ratingOf,
  reAnswer,
  removeFailed,
  replaceQueue,
  retainInQueue,
  reviewOf,
  rotateQueue,
  runKindOf,
  showCard,
  startLearning as beginLearningRun,
  startReview as beginReviewRun,
  correctnessOf,
  type MemoryFlow,
  type MemoryRun,
} from "@/features/memory/flow";
import {
  buildLearningSessionOf,
  buildReviewSessionOf,
  buildSessions,
  loadMemoryState,
  memorySectionOf,
  planLearningQueueFromDisk,
  planReviewSessionFromDisk,
  withProgress,
  withSyncedMasteredIds,
} from "@/features/memory/sessionStore";
import {
  EMPTY_IDS,
  bankLearningProgressOf,
  dueCountOf,
  hasOngoingRoundOf,
  isLearnableOf,
  learnableCountOf,
  learnedTodayOf,
  learningCountOf,
  learningRoundProgressOf,
  masteredCountOf,
  newCountOf,
  nextBatchSizeOf,
  pendingRetryCountOf,
  reviewQueueTodayOf,
  reviewIntervalPreviewOf,
  reviewRoundProgressOf,
  reviewForecastOf,
  reviewOccupiedSlotsOf,
  reviewableCountOf,
  reviewedTodayOf,
  settlesOnAdvanceOf,
  reviewingCountOf,
  roundMasteredOf,
  targetPerRoundOf,
  touchedTodayOf,
  type MemoryQueryInput,
  type MemoryRoundProgress,
  type ReviewForecastDay,
} from "@/features/memory/sessionQueries";
import {
  createMemorySchedule,
  type MemorySchedule,
} from "@/features/memory/schedule";
import { nextRev } from "@/lib/rev";
import { notifyStorageWrite } from "@/lib/storageBus";
import { debugLog, sessionSummary } from "@/lib/debug";
import {
  createLearningSession,
  createSessionId,
} from "@/features/memory/session";
import {
  devAddDay,
  devDayOffset,
  devNow,
  devResetDays,
} from "@/features/memory/devClock";
import {
  createDefaultMemorySettings,
  sanitizeMemorySettings,
} from "@/features/memory/settings";
import {
  GlobalSettingsStore,
  globalSettingsStore,
} from "@/features/globalSettings.svelte";
import type {
  CopyQuestionOptions,
  CopyQuestionResult,
  FlashTone,
} from "@/quiz/session/types";
import {
  ProgressSessionBase,
  type SessionDeps,
} from "@/quiz/session/ProgressSessionBase.svelte";
import {
  buildRuntimeState,
  createEmptyStoredState,
  isUntouchedStoredState,
  loadStoredState,
  removeStoredState,
  saveState,
} from "@/store";
import {
  createDefaultBankSettings,
  sanitizeBankSettings,
} from "@/bankSettings";
import { STORAGE_PREFIX_QUESTIONS } from "@/config";
import { QUESTION_TYPES_LOGIC } from "@/quiz/types/registry-logic";
import {
  memoryAnswerKind,
  MEMORY_ANSWER_CODE,
  type MemoryAnswerKind,
} from "@/quiz/types/memory/logic";
import {
  QuestionCopyPattern,
  type QuestionCopyContext,
} from "@/quiz/types/types";
import { appSound, type AppSoundEvent } from "@/sound";
import { shuffle } from "@/features/quiz";

export type MemoryRunKind = MemoryRun["kind"];

/**
 * 三档自评 → 反馈档位 + 反馈音。
 *
 * 「模糊」是**独立的一档**，不折进「知道」：它不进轮内连对、不计错，答案卡
 * 本来就是黄色（`answerTone: warning`），所以氛围光也该是黄的、声音也该是
 * `warning`（两声同音的轻推），和「知道」（绿 / check）、「忘记」（红 / error）
 * 都能一耳朵分开。以前把模糊算作 `correct`，于是三种自评只有两种反馈。
 */
const FEEDBACK_BY_KIND = {
  know: { tone: "correct", sound: "answer-correct" },
  fuzzy: { tone: "fuzzy", sound: "memory-fuzzy" },
  forget: { tone: "wrong", sound: "answer-wrong" },
} as const satisfies Record<
  MemoryAnswerKind,
  { tone: FlashTone; sound: AppSoundEvent }
>;

/** 两个模式共用的 deps 形状，保留旧名字方便调用方按模式引用。 */
export type MemorySessionDeps = SessionDeps;

export class MemorySession extends ProgressSessionBase {
  bank: MemoryBank = $state.raw(null as unknown as MemoryBank);
  questions: MemoryQuestion[] = $state.raw([]);
  private questionsById = $derived(
    new Map(this.questions.map((q) => [q.id, q])),
  );

  /**
   * 会话流（首页 / 学习 / 复习 + 屏上那张卡）。
   *
   * 唯一的写入口是 `@/features/memory/flow` 里那几个纯函数；这里对外只暴露
   * 只读投影（`run` / `currentQuestion` / `showResult` / `answerKind` / …）。
   */
  private flow: MemoryFlow = $state(IDLE_FLOW);
  /**
   * 出题序号：每次 `selectNext()` 都 +1。
   *
   * 题干字号的过渡要按「一次出题」而不是「一道卡」来分界：同一道卡被排回队尾
   * 再次出现时（答错后重来、池子里只有一两道卡）它仍然是新的一次展示，不该
   * 从答案页的小字号动画回大字号。UI 用它做 `{#key}`。
   */
  presentationSeq = $state(0);
  /**
   * 当前的学习轮（`null` = 没有进行中的一轮）。
   *
   * **本轮的唯一真相**：目标、这一批、已掌握都在这里，池子是它的投影。
   * 它跟着 `memory.sessions.learning` 一起落盘 / 同步，学到一半退出、
   * 刷新、换设备都能续上；「结束本轮」= 置 `null` 并删掉会话。
   *
   * 它**不在 `flow` 里**：学习轮是题库级状态，去复习时也留着（回到学习要接着学）。
   */
  round: MemoryRoundState | null = $state(null);
  /** 用户刚点的自评（表单草稿；换卡时清空）。 */
  selectedAnswers: number[] = $state([]);
  /**
   * 活动池回队顺序（仅运行期）：每次点「下一题」未掌握回队时递增盖戳，
   * 让刚出现过且未掌握的卡片稳定排在分割线下方第一位。
   */
  private poolRequeueOrder = $state<Record<string, number>>({});
  private poolRequeueSeq = 0;
  /** 临时调试：当前快进的天数（响应式，供 UI 与 now() 使用） */
  debugOffset = $state(0);

  /** 会话时钟：每分钟 +1，让 `now` 的 getter 建立响应式依赖（跨 5 点自动刷新）。 */
  private clockTick = $state(0);

  /**
   * 正在从盘上重读（`reloadFromStorage`）。
   *
   * 重读过程中会调 `selectNext()` 之类「本来要落盘」的动作，但那一刻内存还没有
   * 稳定下来——此时 `save()` 会把半成品写回盘上，甚至盖掉刚同步下来的合并结果。
   * 所以重读期间**一律不写**：盘上那份就是刚刚写进来的，不需要再写一遍。
   */
  private isReloading = false;

  /**
   * 已经落盘的两份会话（`learning` / `review` 的唯一元数据与持久化真相）。
   *
   * **必须响应式**：进度条的分子分母（`reviewedIds` / `reviewTotal`）直接读它，
   * 而「盘上那份被同步改写」这条路径不会碰 `appState` 里的其它字段——不响应式的话
   * 数字变了界面也不重算。
   */
  private savedSessions = $state<MemorySessionsState | undefined>(undefined);

  appState: RuntimeState = $state(buildRuntimeState([], createEmptyState()));

  private readonly bankId: string;
  /**
   * 固定时间源（只有测试会传）。
   *
   * 生产环境不设置它：`now` getter 每次都现算 `Date.now() + debugOffset`，
   * 这样调试里「加一天」能立刻对已挂载的会话生效。之前把偏移捕获进闭包，
   * 导致加天数对当前会话无效（总览里的「N 天后复习」永远不变）。
   */
  private readonly fixedNow: (() => number) | null = null;

  constructor(
    bank: MemoryBank,
    deps: MemorySessionDeps,
    globalSettingsRef: GlobalSettingsStore = globalSettingsStore,
    options: { now?: () => number } = {},
  ) {
    super(deps, globalSettingsRef);
    this.bank = bank;
    this.bankId = bank.id;
    this.questions = bank.questions;
    this.debugOffset = devDayOffset();
    this.fixedNow = options.now ?? null;
    const stored = loadStoredState(bank.id);
    this.appState = this.loadState(stored);
    this.savedSessions = this.appState.memory?.sessions;
    // 进行中的一轮（如果有）：目标 / 这一批 / 已掌握整份读回来
    this.round = this.savedSessions?.learning?.round ?? null;
    this.normalizeQuestionTypes();
  }

  /**
   * 会话时钟心跳。UI 每分钟调一次（`MemoryView` 里的 interval），
   * 让 `now` 这个 getter 重新求值——页面一直开着跨过凌晨 5 点时，
   * 首页的「今日待复习 / 今天学过」不能停在昨天。
   */
  refreshClock(): void {
    this.clockTick += 1;
  }

  /**
   * 同一题库被原地编辑 / 重命名 → 就地同步题目与运行时状态，避免整棵视图重建。
   */
  updateBank(nextBank: MemoryBank): void {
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
    const validIds = new Set(this.questions.map((q) => q.id));
    this.appState = buildRuntimeState(this.questions, this.appState);
    this.savedSessions = this.appState.memory?.sessions;
    this.round = this.savedSessions?.learning?.round ?? null;

    if (this.run === "learning") {
      if (!this.round) {
        this.finishSession();
        return;
      }
      this.syncPoolToRound();
      const currentId = cardIdOf(this.flow);
      if (
        currentId === null ||
        !validIds.has(currentId) ||
        !queueOf(this.flow).includes(currentId)
      ) {
        this.selectNext();
      }
    } else if (this.run === "reviewing") {
      const review = reviewOf(this.flow);
      if (review) {
        const nextQueue = queueOf(this.flow).filter((id) => validIds.has(id));
        const filtered = filterReviewFields(
          {
            targets: review.target,
            failed: review.failed,
            streaks: review.streaks,
            penalties: review.penalties,
          },
          (id) => validIds.has(id),
        );
        this.flow = patchReview(this.flow, {
          target: filtered.targets,
          reviewed: review.reviewed.filter((id) => validIds.has(id)),
          touched: review.touched.filter((id) => validIds.has(id)),
          failed: filtered.failed,
          streaks: filtered.streaks,
          penalties: filtered.penalties,
        });
        this.flow = replaceQueue(this.flow, nextQueue);
        const currentId = cardIdOf(this.flow);
        if (currentId === null || !validIds.has(currentId)) {
          if (nextQueue.length === 0) {
            this.finishSession();
            return;
          }
          this.selectNext();
        }
      }
    }

    this.save();
  }

  /**
   * 盘上那份被外部改写（同步拉取 / 合并 / 导入覆盖）时，直接以盘上为准重读。
   *
   * 是否打断当前作答由云同步的 `SyncPromptDialog` 统一把关（点「稍后」不会写盘，
   * 点「现在更新」立即写盘并触发重读）：
   *   - `idle` → 刷新快照；
   *   - `learning` → 按盘上学习会话重建队列与当前卡，本轮已完成或清空则回到首页；
   *   - `reviewing` → 按盘上复习会话重建队列与当前卡，今日待复习已清空则回到首页。
   */
  reloadFromStorage(): void {
    if (this.isReloading) return;
    this.isReloading = true;
    try {
      // 外部覆盖导入进度时会清零 devClock，同步内存里的偏移快照
      this.debugOffset = devDayOffset();
      const stored = loadStoredState(this.bankId);
      const next = this.loadState(stored);
      const disk = next.memory?.sessions;

      this.appState = next;
      this.savedSessions = disk;
      this.round = disk?.learning?.round ?? null;

      switch (this.run) {
        case "idle":
          break;
        case "learning":
          this.reloadLearningFromDisk(disk?.learning);
          break;
        case "reviewing":
          this.reloadReviewFromDisk(disk?.review);
          break;
      }

      debugLog(
        "session:reload",
        `run=${this.run} disk:${sessionSummary({ memory: { sessions: disk } })}` +
          ` queue:${queueOf(this.flow).length}`,
      );
    } finally {
      this.isReloading = false;
    }
  }

  /** 按盘上学习会话组装当前轮队列（供 `startLearning` 与 `reloadFromStorage` 共用）。 */
  private buildLearningQueueFromDisk(
    stored: MemoryLearningSession | undefined,
    round: MemoryRoundState,
    resumable: boolean,
  ): string[] {
    return planLearningQueueFromDisk({
      activePoolIds: this.appState.activePool.map((item) => item.id),
      stored,
      round,
      resumable,
      shuffle,
    });
  }

  private resetPoolRequeueOrder(): void {
    this.poolRequeueOrder = {};
    this.poolRequeueSeq = 0;
  }

  /** 挂载学习轮并展示首卡（供 `startLearning` 与 `reloadFromStorage` 共用）。 */
  private mountLearningRun(
    queue: string[],
    stored: MemoryLearningSession | undefined,
    options: { playStartSound: boolean; settleAnswered: boolean },
  ): void {
    this.resetPoolRequeueOrder();
    this.flow = beginLearningRun(queue);
    this.selectedAnswers = [];
    // `selectNext()` 末尾会落盘一次，避免开轮连续双写 localStorage（重读期间 `save()` 自动跳过）
    this.selectNext();
    if (options.playStartSound) appSound.play("session-start");
    // 上次停在答案页：答案已经写进 `progress`，恢复时先走一次结算
    if (
      options.settleAnswered &&
      stored?.answered &&
      stored.currentId === cardIdOf(this.flow)
    ) {
      this.advanceQuestionFlow();
    }
  }

  /** 按盘上最新的学习会话重建当前学习轮；若本轮已完成或已清空，立刻回到首页。 */
  private reloadLearningFromDisk(
    stored: MemoryLearningSession | undefined,
  ): void {
    this.syncPoolToRound();
    if (
      !this.round ||
      this.appState.activePool.length === 0 ||
      isMemoryRoundComplete(this.round)
    ) {
      this.round = null;
      this.flow = finishRun();
      this.selectedAnswers = [];
      this.appState = { ...this.appState, activePool: [] };
      this.deps.toast("本轮学习已完成");
      return;
    }

    const queue = this.buildLearningQueueFromDisk(stored, this.round, true);
    if (queue.length === 0) {
      this.round = null;
      this.flow = finishRun();
      this.selectedAnswers = [];
      this.appState = { ...this.appState, activePool: [] };
      this.deps.toast("本轮学习已完成");
      return;
    }

    this.mountLearningRun(queue, stored, {
      playStartSound: false,
      settleAnswered: true,
    });
  }

  /**
   * 按今天到期队列与盘上复习会话构建当前复习计划
   * （供 `startReview` 与 `reloadFromStorage` 共用）。
   */
  private buildReviewSessionFromDisk(
    stored: MemoryReviewSession | undefined,
    options: { bumpRevOnNewDay: boolean },
  ): {
    todayIds: string[];
    sameDay: boolean;
    session: MemoryReviewSession;
  } {
    return planReviewSessionFromDisk({
      today: dayKeyOf(this.now),
      todayIds: this.reviewQueueToday().map((q) => q.id),
      stored,
      bumpRevOnNewDay: options.bumpRevOnNewDay,
      shuffle,
      progress: this.progress,
      now: this.now,
    });
  }

  /** 挂载复习轮并展示首卡（供 `startReview` 与 `reloadFromStorage` 共用）。 */
  private mountReviewRun(
    session: MemoryReviewSession,
    stored: MemoryReviewSession | undefined,
    sameDay: boolean,
    options: { playStartSound: boolean },
  ): void {
    this.resetPoolRequeueOrder();
    this.flow = beginReviewRun(session.queue, {
      target: { ...session.targets },
      reviewed: [...session.doneIds],
      touched: [...session.touchedIds],
      failed: [...session.failed],
      streaks: { ...session.streaks },
      ...(session.penalties ? { penalties: { ...session.penalties } } : {}),
    });
    this.selectedAnswers = [];
    this.appState = {
      ...this.appState,
      // 复习轮借 `activePool` 当到期队列用；仅作运行时投影，不落盘
      activePool: session.queue.map((id) => ({
        id,
        consecutiveCorrect: session.streaks[id] ?? 0,
        hasEverMistaken: false,
        hasBeenShown: false,
        lastSelectedRound: 0,
      })),
    };
    this.selectNext();
    if (options.playStartSound) appSound.play("session-start");
    if (
      sameDay &&
      stored?.answered &&
      stored.currentId === cardIdOf(this.flow)
    ) {
      this.advanceQuestionFlow();
    }
  }

  /** 按盘上最新的复习会话重建当前复习轮；若今日待复习已清空，立刻回到首页。 */
  private reloadReviewFromDisk(
    stored: MemoryReviewSession | undefined,
  ): void {
    const { todayIds, sameDay, session } = this.buildReviewSessionFromDisk(
      stored,
      { bumpRevOnNewDay: false },
    );

    if (todayIds.length === 0 || session.queue.length === 0) {
      this.flow = finishRun();
      this.selectedAnswers = [];
      this.appState = { ...this.appState, activePool: [] };
      if (session.doneIds.length > 0) {
        this.deps.toast(
          "本轮复习完成",
          `共复习 ${session.doneIds.length} 道卡片。`,
          "success",
        );
      } else {
        this.deps.toast("今天没有需要复习的题目");
      }
      return;
    }

    this.mountReviewRun(session, stored, sameDay, { playStartSound: false });
  }

  // ── ProgressSessionBase 的三个挂钩 ──────────────────────────────────

  protected get sessionQuestions(): readonly Question[] {
    return this.questions;
  }

  protected get sessionState(): RuntimeState {
    return this.appState;
  }

  // ── 会话流（只读投影） ──────────────────────────────────────────────

  /**
   * 只读查询的输入。
   *
   * 每次读都会碰到 `appState` / `flow` / `round` / `savedSessions`，所以函数内部
   * 怎么算都仍然在 Svelte 的依赖图里——投影搬到 `sessionQueries.ts` 之后，
   * 「盘上那份被同步改写 → 数字跟着变」这条链没有断。
   */
  private get query(): MemoryQueryInput {
    return {
      appState: this.appState,
      flow: this.flow,
      questions: this.questions,
      now: this.now,
      round: this.round,
      savedSessions: this.savedSessions,
    };
  }

  /** 当前会话：首页 / 学习 / 复习 */
  get run(): MemoryRunKind {
    return runKindOf(this.flow);
  }

  /** 本轮是否正在进行（首页为 false）。键盘层用它决定 Esc 是否生效。 */
  get isSessionActive(): boolean {
    return runKindOf(this.flow) !== "idle";
  }

  /**
   * 屏上有没有**用户已经投入过**的东西（同步要覆盖本地前的唯一判据）。
   *
   * 记忆模式的一轮本身就是"投入"：队列、当前卡、连对都在这份会话里，
   * 覆盖会把它换掉。首页（`idle`）则没有任何东西可丢，云端更新直接落地。
   */
  get hasWorkInProgress(): boolean {
    return this.run !== "idle";
  }

  /**
   * 屏上那张卡（首页 / 队列空时为 `null`）。
   *
   * **必须排在 `currentTypeDef` 前面**：`$derived` 字段按书写顺序初始化，
   * 反过来的话后者读前者会命中「used before its initialization」。
   */
  currentQuestion: Question | null = $derived(
    this.lookupQuestion(cardIdOf(this.flow)),
  );

  /** 当前这道卡的题型逻辑（复制与键盘分发使用）。 */
  currentTypeDef = $derived(
    this.currentQuestion
      ? QUESTION_TYPES_LOGIC[this.currentQuestion.type]
      : null,
  );

  /** 是否已经亮出答案。 */
  get showResult(): boolean {
    return isAnswered(this.flow);
  }

  /** 当前这道卡这一轮的自评结果（知道 / 模糊 / 忘记）；题干页恒为「知道」。 */
  get answerKind(): MemoryAnswerKind {
    return ratingOf(this.flow) ?? "know";
  }

  /** 最终判定（「知道 / 模糊」算没答错；「记错了」会把 isCorrect 翻回 false） */
  get isCorrect(): boolean {
    return correctnessOf(this.flow);
  }

  /**
   * 本轮「复习完成」还需要连对几次（key = 题 id）。
   * 默认 1（答对一次就完成本轮）；答错后提到 `correctStreakToMaster`（默认 3）。
   *
   * 只在复习时才有值——它长在会话流的「复习」那一支上，首页 / 学习时读它得到
   * 空对象，不会出现「上一轮复习的待办漏到这一轮」。
   */
  get reviewTarget(): Readonly<Record<string, number>> {
    return reviewOf(this.flow)?.target ?? EMPTY_REVIEW_TARGET;
  }

  /**
   * 复习：今天这一轮的总题数（进度条分母）。
   *
   * 分母 = **今天已过关的 + 今天还能复习的**（后者与首页 `reviewableCount`、
   * 「复习」入口的队列同一份判据）。答错补回来的卡本来就在这一批里，不会把它撑大；
   * 只有题库被改（卡没了）时才收敛。
   *
   * 跑着时读会话流（一轮之内分母稳定，中途退出 / 刷新 / 换设备都接着数）；
   * 回到首页后读盘上今天那份 + 今天到期的——**不读盘上 `queue` 的长度**，
   * 那份队列只是顺序提示，跨天时会留着已经推到未来的卡。
   */
  get reviewTotal(): number {
    return reviewedTodayOf(this.query, this.schedule).total;
  }

  /**
   * 复习：今天已经**过关**的题（连对达标；进度条靠它变绿）。
   *
   * 注意不是「答过」：答「忘记 / 模糊」的卡还在队列里，不算过关。
   * 答过的清单另有一份 `touchedIds`，只用于统计。
   */
  get reviewedIds(): readonly string[] {
    return reviewedTodayOf(this.query, this.schedule).reviewed;
  }

  /**
   * 「今天过了哪几道 / 一共几道」的实现在 `sessionQueries.reviewedTodayOf`：
   * 复习轮跑着时读会话流，退回首页后读盘上今天那份。
   */

  /**
   * 本轮复习里被降级过的题（「忘记」→ 阶梯归零；「模糊」→ 阶梯退一级）。
   *
   * 「这一轮完成」≠「掌握了」：降级说明没记住，阶梯已经被调低。
   * 所以本轮连对达标时，只要这道在本轮降级过，就**不允许**再推进阶梯，
   * 否则答错那道会和一次答对那道拿到同样的间隔（之前的 bug），
   * 「模糊」退掉的那一级也会立刻被加回来。
   */
  get failedThisRound(): readonly string[] {
    return reviewOf(this.flow)?.failed ?? EMPTY_IDS;
  }

  // ── 记忆模式自己的进度与设置 ────────────────────────────────────────

  /** 每道题的复习阶梯（来自 `appState.memory`） */
  progress = $derived<MemoryProgressMap>(
    this.appState.memory?.progress ?? {},
  );

  /**
   * 当前会话的统一排班投影（响应式缓存）：
   * 首页、总览列表、热力图、7 日预报与今日队列共用同一份计算结果，
   * 避免单次渲染内重复执行全局负载均衡，并确保占用槽位口径完全一致。
   */
  schedule: MemorySchedule = $derived.by(() =>
    createMemorySchedule(
      this.progress,
      this.now,
      reviewOccupiedSlotsOf(this.query),
    ),
  );

  /** 记忆模式的按库设置（复习阶梯阈值等） */
  memorySettings = $derived<MemoryBankSettings>(
    this.appState.memory?.settings ?? createDefaultMemorySettings(),
  );

  /** 当前题的连对次数（UI 文案用；学习读 `progress.streak`，复习读 `flow.review.streaks`） */
  get currentStreak(): number {
    if (this.run === "reviewing") return this.reviewStreak;
    const id = this.currentQuestion?.id;
    return id ? (this.progress[id]?.streak ?? 0) : 0;
  }

  /** 复习轮内当前题已经连对几次 */
  get reviewStreak(): number {
    const id = this.currentQuestion?.id;
    return id ? (reviewOf(this.flow)?.streaks[id] ?? 0) : 0;
  }

  /** 当前题在本轮的连对次数 */
  currentPoolItem = $derived(
    this.appState.activePool.find(
      (item) => item.id === this.currentQuestion?.id,
    ),
  );

  /**
   * 「连续正确次数」N。学习模式用它做学会门槛；
   * 复习模式只在答错之后用它作为「本轮复习完成」所需次数。
   */
  get streakToLearn(): number {
    return Math.max(1, this.appState.settings.correctStreakToMaster);
  }

  /** 当前卡片在 UI 上显示的连对需求（学习 = N；复习 = 本轮目标） */
  requiredStreak = $derived.by(() => {
    if (this.run !== "reviewing") return this.streakToLearn;
    const id = this.currentQuestion?.id;
    return id ? (this.reviewTarget[id] ?? 1) : 1;
  });

  // 这几个计数写成 getter：它们要读 constructor 里赋值的 this.questions，
  // 用 $derived 字段会被 TS 判成「used before initialization」。
  get newCount(): number {
    return newCountOf(this.query);
  }
  get reviewingCount(): number {
    return reviewingCountOf(this.query);
  }
  get learningCount(): number {
    return learningCountOf(this.query);
  }
  get masteredCount(): number {
    return masteredCountOf(this.query);
  }
  /** 今日到期待复习数量 */
  get dueCount(): number {
    return dueCountOf(this.query, this.schedule);
  }

  /**
   * 今天还没补完的「答错后重新连对」数量。
   *
   * 这些卡已经在答错时被推到明天（`nextDue` = 明天），所以不在 `dueCount` 里，
   * 但本轮还没完成——今天重新进复习时必须继续出现。
   */
  get pendingRetryCount(): number {
    return pendingRetryCountOf(this.query);
  }

  /**
   * 今天可以进入复习的卡片数：到期的 + 还没补完连对的。
   *
   * **直接数 `reviewQueueToday()` 的长度**，不再自己拼一遍「到期 + 待补」——
   * 首页这个数字与「复习」入口的队列必须是同一个判据，否则会出现
   * 「首页说还有 12 道，点进去却说今天没有需要复习的题目」（真踩过）。
   * 这里多算一次队列很便宜（题量级的一次 filter），换来的是两边不会各说各话。
   */
  get reviewableCount(): number {
    return reviewableCountOf(this.query, this.schedule);
  }

  /** 近 7 日预计待复习量（含今天原本总量，不扣减今日已完成） */
  get reviewForecast(): ReviewForecastDay[] {
    return reviewForecastOf(this.query, 7, this.schedule);
  }

  /** 复习模式下当前卡三档自评的下次间隔预览（非复习模式或非复习中卡片返回 null） */
  get reviewIntervalPreview(): MemoryReviewIntervalPreviews | null {
    return reviewIntervalPreviewOf(this.query);
  }

  /**
   * 当前时间（带调试用的天数偏移）。
   * UI 想算「还有几天到期」时必须用这个，不要直接 `Date.now()`——
   * 否则调试里「加一天」之后，界面上的天数不会跟着变。
   */
  get now(): number {
    // 订阅会话时钟：每跳一次，所有依赖「今天」的 derived 都会重算。
    // 不读这个字段的话，`Date.now()` 的变化不会进 Svelte 的依赖图。
    void this.clockTick;
    return this.fixedNow ? this.fixedNow() : devNow(this.debugOffset);
  }

  /**
   * 本轮学习目标（题）。
   *
   * 有进行中的一轮就用**那一轮的目标**（开轮时定下，中途改设置不影响它）；
   * 没有就用设置里的 `roundTarget`（首页「每轮 N 道」的文案）。
   */
  get targetPerRound(): number {
    return targetPerRoundOf(this.query);
  }

  /** 本轮已经掌握了几道（UI / 测试都用它，读的是轮模型） */
  get roundMastered(): number {
    return roundMasteredOf(this.query);
  }

  /** 本轮目标；没有进行中的一轮时是 0（`MemoryHome` 据此判断「是不是在续轮」） */
  get roundGoal(): number {
    return this.round?.goal ?? 0;
  }

  /** 本轮学习已完成多少 / 共多少（进度条用） */
  get roundCompletedCount(): number {
    return Math.min(this.roundMastered, this.targetPerRound);
  }

  /** 复习进度：今天已经复习了几道 */
  get reviewDoneCount(): number {
    return this.reviewedIds.length;
  }

  /** 本轮学习三态进度（已掌握 / 已见过未掌握 / 总数 + 颜色分段） */
  get learningRoundProgress(): MemoryRoundProgress {
    return learningRoundProgressOf(this.query);
  }

  /** 整份题库的总体学习进度（首页「学习新的题目」按钮底部进度条） */
  get bankLearningProgress(): MemoryRoundProgress {
    return bankLearningProgressOf(this.query);
  }

  /** 本轮复习三态进度（已过关 / 已见过未过关 / 总数 + 颜色分段） */
  get reviewRoundProgress(): MemoryRoundProgress {
    return reviewRoundProgressOf(this.query);
  }

  /**
   * 复习：今天**答过**几道（含「忘记 / 模糊」）。
   *
   * 与 `reviewDoneCount` 的区别是「碰过」和「过关」：进度条只认后者。
   * 这个数字只用于统计口径（「今天看过 12 张、过了 9 张」）。
   */
  get touchedCount(): number {
    return touchedTodayOf(this.query).length;
  }

  /** 首页「学习新的题目」这次会学几道 */
  get nextBatchSize(): number {
    return nextBatchSizeOf(this.query);
  }

  /**
   * 学到一半（这一轮还有没学完的卡），下次点「学习新的题目」接着这一轮继续。
   *
   * 判据是**轮模型里还剩几道能学的**，不是「池子里有没有条目」——池子只是轮的
   * 投影，复习期间它还被借去当到期队列了（以前用池子判断，于是「学完一轮后去
   * 复习」会让首页以为还有半轮）。
   */
  get hasOngoingRound(): boolean {
    return hasOngoingRoundOf(this.query);
  }

  /** 这道卡还能学吗（没学过，或者学到一半）。与 `poolCandidates` 同一份判据。 */
  private isLearnable(id: string): boolean {
    return isLearnableOf(this.query, id);
  }

  /**
   * 今天是否已经学完过一轮（`memory.learnedDay` 是不是今天）。
   *
   * 首页据此把「学习」按钮降一档颜色：今天学过一轮之后按钮不再是加重色，
   * 但仍然可以点（点了就是再学一轮）。跨过凌晨 5 点自然失效。
   * `learnedDay` 是 DayKey（YYYYMMDD），比较的是日期而不是绝对时刻。
   */
  get learnedToday(): boolean {
    return learnedTodayOf(this.query);
  }

  /** 「学习新的题目」还能学几道：没学过的 + 学到一半的 */
  get learnableCount(): number {
    return learnableCountOf(this.query);
  }

  private lookupQuestion(id: string | null): Question | null {
    if (id === null) return null;
    return this.questionsById.get(id) ?? null;
  }

  /**
   * 给题库里的题目补上 `type: "memory"`。
   *
   * 记忆模式的题目本来就没有 type 字段，是解析时统一补成 "memory" 的；
   * 但重构之前存进 localStorage 的题库没有这一步，读出来 type 是 undefined，
   * `QUESTION_TYPES[undefined]` 会直接崩。这里兜一次底并把修正后的题库写回。
   */
  private normalizeQuestionTypes(): void {
    const missing = this.questions.some((q) => q.type !== "memory");
    if (!missing) return;
    const normalized = this.questions.map((q) => ({
      ...q,
      type: "memory" as const,
    }));
    // 替换引用（`questions` 为 `$state.raw`，不可原地 splice）
    this.questions = normalized;
    this.questionsById = new Map(normalized.map((q) => [q.id, q]));
    this.appState = buildRuntimeState(this.questions, this.appState);
    const key = STORAGE_PREFIX_QUESTIONS + this.bankId;
    try {
      localStorage.setItem(key, JSON.stringify(normalized));
      notifyStorageWrite(key);
    } catch (error) {
      console.warn("Failed to persist normalized memory question types:", error);
    }
  }

  // ── 会话入口 ────────────────────────────────────────────────────────

  /**
   * 开始「学习新的题目」。
   *
   * 先看盘上有没有**这一轮**的学习会话：
   *   - 有（同一轮、还没学完）→ 接着打开：队列 / 当前题 / 已掌握原样恢复
   *   - 没有 → 开新的一轮：挑一批卡，目标取「设置」与「这一批有几道」的小值
   *
   * 会话默认不存在，只有开过一轮才会写；学完 / 结束本轮时删掉。
   */
  startLearning(options: { silent?: boolean } = {}): void {
    // 同 `startReview`：进入前以盘上为准，别拿构造时那份快照决定「有没有一轮可续」
    this.reloadFromStorage();
    const stored = this.savedSessions?.learning;
    const resumable =
      stored !== undefined &&
      this.round !== null &&
      stored.round.cardIds.join("\u0000") === this.round.cardIds.join("\u0000") &&
      this.hasOngoingRound;

    if (!resumable) {
      if (!this.hasOngoingRound) {
        // 旧的一轮（如果还有残留）作废：新的一轮就是新的一批、新的目标
        this.round = this.pickRound();
        if (!this.round) {
          this.deps.toast("没有新的题目了", "去「复习」里继续吧。");
          return;
        }
      }
      // 开新一轮会话元数据：统一落在 savedSessions.learning（唯一真相）
      this.savedSessions = buildSessions(
        createLearningSession({
          id: createSessionId(),
          day: dayKeyOf(this.now),
          round: this.round!,
          queue: memoryRoundRemaining(this.round!),
          currentId: null,
          answered: false,
          rev: nextRev(this.savedSessions?.learning?.rev ?? 0),
        }),
        this.savedSessions?.review,
      );
    }

    // 池子 = 轮里还没学完的卡（顺序与 `cardIds` 一致）。
    // 复习轮借 `activePool` 当到期队列，所以**每次进学习都要重建一次**。
    this.syncPoolToRound();
    if (this.appState.activePool.length === 0) {
      this.deps.toast("没有新的题目了", "去「复习」里继续吧。");
      this.round = null;
      this.clearLearningSession();
      this.save();
      return;
    }

    const queue = this.buildLearningQueueFromDisk(
      stored,
      this.round!,
      resumable,
    );

    if (queue.length === 0) {
      this.deps.toast("没有新的题目了", "去「复习」里继续吧。");
      this.round = null;
      this.clearLearningSession();
      this.save();
      return;
    }

    this.mountLearningRun(queue, stored, {
      playStartSound: !options.silent,
      settleAnswered: resumable,
    });
  }

  /**
   * 挑一批卡开一轮：数量取「设置里的每轮题数」，但**不超过题库里真能学出来的数量**。
   *
   * 候选由 `poolCandidates` 给出（没学过的 + 学到一半的，已按顺序 / 随机排好），
   * 所以「这一批」与首页那句「还有 N 道 · 每轮 M 道」是同一个来源。
   */
  private pickRound(): MemoryRoundState | null {
    const target = Math.max(1, this.memorySettings.roundTarget);
    const candidates = this.poolCandidates(new Set()).slice(0, target);
    return createMemoryRound(
      candidates.map((q) => q.id),
      target,
    );
  }

  /**
   * 今天这一轮的复习队列：**到期的 + 还没补完连对的**，与首页 `dueCount` /
   * `reviewableCount` 同一份判据。
   *
   * 这里刻意**不看** `doneIds`：那份清单只回答「进度条现在是多少」，
   * 不回答「这道卡今天还能不能练」。到期就得能复习：今天的卡今天想再过一遍
   * 是完全正常的需求，分母会跟着长。
   */
  private reviewQueueToday(): MemoryQuestion[] {
    return reviewQueueTodayOf(this.query, this.schedule);
  }

  /**
   * 开始「复习」。
   *
   * - 盘上有**今天**的会话 → 接着打开：队列顺序、当前题、过关清单、连对次数都留着
   *   （这就是「复习到 3 / 5，换设备打开还是 3 / 5」）
   * - 盘上是**昨天**的 → 今天重新排一轮，计数归零（`doneIds` / `targets` / `failed` /
   *   `streaks` 全部清空）。昨天没做完的卡如果今天仍然到期，本来就在今天的队列里；
   *   已经被推到未来的那些不属于今天，不带进来
   * - 盘上没有 → 新建今天这一份
   *
   * **队列一律由今天这一批重新算**（`reviewQueueToday`），盘上那份 `queue` 只贡献
   * 顺序与「停在哪张」：它是一份计划，不是事实——跨天续做时它会留着已经被推到
   * 未来的卡，于是出现「首页说 3 道、点进去 39 道」。
   *
   * 出题顺序：同一天续做保留原顺序；新的一天 / 新开一轮打散。
   */
  startReview(options: { silent?: boolean } = {}): void {
    // 进入前先以盘上为准：同步可能刚把另一台设备的进度写下来，而这里的
    // `savedSessions` 还是构造时那份（订阅通知能覆盖绝大多数情况，但「同步在
    // 视图挂载之前就完成了」这类时序只能靠入口这一次重读兜住）。
    this.reloadFromStorage();
    const stored = this.savedSessions?.review;
    const { todayIds, sameDay, session } = this.buildReviewSessionFromDisk(
      stored,
      { bumpRevOnNewDay: true },
    );

    if (todayIds.length === 0 || session.queue.length === 0) {
      this.deps.toast("今天没有需要复习的题目");
      return;
    }

    this.savedSessions = buildSessions(this.savedSessions?.learning, session);
    this.mountReviewRun(session, stored, sameDay, {
      playStartSound: !options.silent,
    });
  }

  /** 当前活动池投影（分割线上方已掌握，下方学习中 / 待复习，剔除当前题）。 */
  get pool(): MemoryPoolSnapshot {
    return buildMemoryPoolSnapshot({
      run: this.flow.run,
      currentId: cardIdOf(this.flow),
      round: this.round,
      progress: this.progress,
      questionsById: this.questionsById,
      streakToLearn: this.streakToLearn,
      requeueOrder: this.poolRequeueOrder,
    });
  }

  /** 展开 / 收起活动池（持久化到设备本地 `ui.showPool`）。 */
  togglePool(): void {
    this.appState.ui.showPool = !this.appState.ui.showPool;
    this.save();
    appSound.play(
      this.appState.ui.showPool ? "pool-expand" : "pool-collapse",
    );
  }

  /** 回到首页。 */
  exitSession(options: { silent?: boolean } = {}): void {
    const wasActive = this.run !== "idle";
    const wasLearning = this.run === "learning";
    // 先把当前 flow 投影进内存中的 `savedSessions`（保留队列与当前题），
    // 再收掉 flow 并一次性落盘，避免先 `save()` 再 `persistOrRemove()` 连续双写。
    this.savedSessions = this.buildSessions(this.savedSessions);
    this.flow = finishRun();
    this.resetPoolRequeueOrder();
    this.selectedAnswers = [];
    // 这一轮整个留着（`round` 不动）：下次「学习新的题目」接着这一轮继续。
    // 例外是一次自评都没提交过的一轮（`dropUntouchedRound`）。
    if (wasLearning) this.dropUntouchedRound();
    this.persistOrRemove();

    if (wasActive && !options.silent) appSound.play("session-end");
  }

  /**
   * 学习轮一道都没动过就把它丢掉。
   *
   * 判据是轮自己的账（`round.answers === 0` 且没掌握过一张），**不看
   * `progress`**：这批卡里可能有上一轮留下的「学到一半」（跨轮继承连对），
   * 那跟这一轮学没学过没关系——拿它当判据的话，「点开学了又退出」会永远
   * 被当成「接着上一轮 0 / N」。
   *
   * 丢掉之后和「结束本轮」的结局一样：下次点「学习新的题目」是全新的一轮。
   */
  private dropUntouchedRound(): void {
    const round = this.round;
    if (!round) return;
    if (!isMemoryRoundUntouched(round)) return;
    this.round = null;
    this.clearLearningSession();
    this.appState = {
      ...this.appState,
      // 池子是轮的投影（`round === null` ⇒ 池子空），和 `syncPoolToRound` 同一口径
      activePool: [],
    };
  }

  // ── 整轮的动作（总览里的「标熟」 / 答题区的「结束本轮」） ────────────

  /**
   * 把一张卡直接标为已掌握（总览里点两下「标熟」）。
   *
   * 终态与走完复习阶梯得到的「已掌握」完全一致：`state = "mastered"`，
   * level / streak / nextDue 一起清零（与 `advanceReview` 的最后一步同形），
   * `lapses` 原样保留——它是累计答错次数，不属于复习阶梯。
   *
   * 这张卡可能正待在本轮里（甚至就是当前这一题）：如果它在**本轮这一批**里，
   * 就同时记成「本轮已掌握」——否则 `syncPoolToRound` 会把它当成「还没学完」
   * 又塞回池子。本轮之外的卡只改进度，不影响这一轮的计数。
   */
  masterQuestion(id: string): void {
    this.masterQuestions([id]);
  }

  /**
   * 批量把多张卡直接标为已掌握（总览批量标熟）。
   * 一次性更新进度、`masteredIds`、学习轮与复习会话，仅保存一次并播放一次音效。
   */
  masterQuestions(ids: readonly string[]): void {
    const validIds = [...new Set(ids)].filter((id) => this.questionsById.has(id));
    const targets = validIds.filter(
      (id) => this.progress[id]?.state !== "mastered",
    );
    if (targets.length === 0) return;

    const targetSet = new Set(targets);
    const wasCurrent =
      this.currentQuestion !== null && targetSet.has(this.currentQuestion.id);

    let nextMemory = this.appState.memory;
    for (const id of targets) {
      const current = nextMemory?.progress[id];
      if (this.round) {
        this.round = markMemoryRoundMastered(this.round, id);
      }
      nextMemory = this.writeProgress(
        { ...this.appState, memory: nextMemory },
        id,
        {
          state: "mastered",
          level: 0,
          streak: 0,
          nextDue: 0,
          lapses: current?.lapses ?? 0,
        },
      );

      const inRunQueue = queueOf(this.flow).includes(id);
      this.flow = dropFromQueue(this.flow, id);
      this.flow = removeFailed(this.flow, id);
      this.flow = clearReviewTarget(this.flow, id);
      this.flow = clearReviewStreak(this.flow, id);
      this.dropFromSavedReview(id);
      if (this.run === "reviewing" && inRunQueue) {
        this.flow = addReviewed(this.flow, id);
        this.flow = addTouched(this.flow, id);
      }
    }

    this.appState = withSyncedMasteredIds({
      ...this.appState,
      activePool: this.appState.activePool.filter(
        (item) => !targetSet.has(item.id),
      ),
      memory: nextMemory,
    });

    if (this.run === "learning") {
      this.refillRound();
      this.syncPoolToRound();
    }
    this.save();

    const roundCompleted =
      this.round !== null && isMemoryRoundComplete(this.round);
    const completesActiveRound = this.run === "learning" && roundCompleted;
    if (!completesActiveRound) appSound.play("question-mastered");

    if (completesActiveRound) {
      this.finishLearningRound();
      return;
    }

    if (this.run === "idle" && roundCompleted) {
      this.closePausedLearningRound();
      return;
    }

    if (wasCurrent) this.selectNext();
  }

  /**
   * 取消掌握并重置单张卡回「未学习」状态（总览里点两下「重学」）。
   * 记忆模式里「未学习」的唯一表达是移除 `progress[id]`。
   */
  unmasterQuestion(id: string): void {
    this.unmasterQuestions([id]);
  }

  /**
   * 批量将卡片重置为「未学习」（总览批量重学）。
   * 同步清理 `progress`、`masteredIds`、当前学习轮 `masteredIds` 以及复习会话残留。
   */
  unmasterQuestions(ids: readonly string[]): void {
    const validIds = [...new Set(ids)].filter((id) => this.questionsById.has(id));
    if (validIds.length === 0) return;

    const currentProgress = this.appState.memory?.progress ?? {};
    const targetSet = new Set(validIds);
    const hadAnyChange =
      validIds.some((id) => Object.prototype.hasOwnProperty.call(currentProgress, id)) ||
      this.appState.masteredIds.some((id) => targetSet.has(id));
    if (!hadAnyChange) return;

    const nextProgress: MemoryProgressMap = {};
    for (const [id, item] of Object.entries(currentProgress)) {
      if (!targetSet.has(id)) {
        nextProgress[id] = item;
      }
    }

    if (this.round) {
      const nextMasteredIds = this.round.masteredIds.filter(
        (id) => !targetSet.has(id),
      );
      if (nextMasteredIds.length !== this.round.masteredIds.length) {
        this.round = {
          ...this.round,
          masteredIds: nextMasteredIds,
        };
      }
    }

    const wasCurrent =
      this.currentQuestion !== null && targetSet.has(this.currentQuestion.id);

    for (const id of validIds) {
      this.flow = dropFromQueue(this.flow, id);
      this.flow = removeFailed(this.flow, id);
      this.flow = clearReviewTarget(this.flow, id);
      this.flow = clearReviewStreak(this.flow, id);
      this.dropFromSavedReview(id);
    }

    this.appState = withSyncedMasteredIds({
      ...this.appState,
      activePool: this.appState.activePool.filter(
        (item) => !targetSet.has(item.id),
      ),
      memory: this.memorySection(this.appState, { progress: nextProgress }),
    });

    if (this.run === "learning") {
      this.syncPoolToRound();
    }
    this.save();

    if (wasCurrent) this.selectNext();
  }

  /**
   * 静默关闭一个在首页暂停时（`run === "idle"`）因标熟而恰好凑满的学习轮。
   * 记下 `learnedDay` 并清除已落盘的 `sessions.learning`，不触发进行中动画、提示或完成音。
   */
  private closePausedLearningRound(): void {
    this.round = null;
    this.clearLearningSession();
    this.appState = {
      ...this.appState,
      memory: this.memorySection(this.appState, {
        learnedDay: dayKeyOf(this.now),
      }),
      activePool: [],
    };
    this.save();
  }

  /**
   * 「结束本轮」：这一轮作废，然后**退出到首页**（和 `exitSession` 一样离开答题区）。
   *
   * 与「退出本轮」的区别只在轮次留不留：
   *   - 退出（`exitSession`）：回首页，这一轮留着，下次点「学习新的题目」接着学；
   *   - 结束（这里）：回首页，这一轮整个丢掉（`round = null`），
   *     下次点「学习新的题目」是**新的一轮**（tooltip 那句「下次开启新一轮」）。
   *
   * 「丢掉一整轮」的主体就是 `this.round = null`：目标 / 这一批 / 已掌握装在同
   * 一个对象里，不存在「漏清某个字段」的可能。池子是轮的投影，跟着一起空；
   * 这一轮里「学到一半」的卡也一起退回「未学习」（见 `resetLearningCards`）。
   *
   * 只认学习轮：复习轮没有「结束」这个概念（复习队列就是「今天还欠什么」，
   * 按钮也不在那边显示），所以这里不是学习轮就什么都不做。
   */
  endRound(): void {
    if (this.run !== "learning") return;

    // 先记下这一批是谁：轮一丢，就只剩设置里的默认值了
    const batch = new Set(this.round?.cardIds ?? []);
    this.flow = finishRun();
    this.resetPoolRequeueOrder();
    this.selectedAnswers = [];
    this.round = null;
    this.clearLearningSession();
    this.appState = {
      ...this.appState,
      activePool: [],
      memory: this.resetLearningCards(batch),
    };
    // 这里**不写** `learnedDay`：没学完的一轮不算「今天学过一轮」，
    // 首页的学习入口该保持高亮（和 `exitSession` 同一口径）
    //
    // 落盘走 `persistOrRemove`：这一轮作废之后如果什么都不剩（没进度、设置也
    // 没改过），整份存档就该消失，而不是留一份空壳。
    this.persistOrRemove();
    appSound.play("session-end");
  }

  /**
   * 把这一批里「学到一半」的卡退回「未学习」——一轮作废时用。
   *
   * `state: "learning"` 是**轮内**状态：`streak` 是轮内连对，`lapses` 是这一轮
   * 里答错几次。轮作废了，这几张卡就没有「学到一半」可言，而「未学习」在模型
   * 里只有一种表达：**没有那条进度**。以前这里只把 `streak` 清零、状态留着，
   * 于是热力图 / 总览里它们永远显示「学习中」，其实哪儿也不在。
   *
   * 只动这一批（`ids`）：别的卡上的「学到一半」是它们自己那一轮的账（跨轮
   * 继承连对），跟这次「结束本轮」没关系。
   */
  private resetLearningCards(
    ids: ReadonlySet<string>,
    base: RuntimeState = this.appState,
  ): MemoryStoredState {
    const current = base.memory?.progress ?? {};
    const progress: MemoryProgressMap = {};
    let changed = false;
    for (const [id, item] of Object.entries(current)) {
      if (item.state === "learning" && ids.has(id)) {
        changed = true;
        continue;
      }
      progress[id] = item;
    }
    if (!changed) return base.memory ?? this.memorySection(base, {});
    return this.memorySection(base, { progress });
  }

  // ── 本轮「答错后重新连对」的待办 ────────────────────────────────────
  //
  // 实现在 `sessionQueries.retryTargetsTodayOf`：只认今天的会话，且卡片必须
  // 还在复习中（可能已被重置 / 已掌握）。

  // ── 答题流 ──────────────────────────────────────────────────────────

  /**
   * 从**落盘**的复习会话里剔掉一张卡（总览里标熟时用）。
   *
   * `buildReviewSession` 只在复习轮跑着时读 `flow`；在首页标熟时 flow 是 `idle`，
   * 那条路径不会经过它。所以这里直接改这份已落盘的记录——否则「标熟一张还欠
   * 连对的卡」之后，那条待办仍在盘上，下次复习又把它拉回来了。
   */
  private dropFromSavedReview(id: string): void {
    const review = this.savedSessions?.review;
    if (!review) return;

    this.savedSessions = {
      ...this.savedSessions,
      // 标熟也是今天这一轮的变化：带上新 `rev`，否则同步时会被旧快照盖掉
      review: removeCardFromReviewSession(review, id, nextRev(review.rev)),
    };
  }

  /**
   * 把池子**按轮重建**：`activePool = round.cardIds - round.masteredIds`。
   *
   * 这是本轮唯一的「池子从哪来」。以前池子是第二份真相：`endRound` 清一份、
   * `startReview` 挪一份、旧的 `fillActivePool` 补一份，三处都要记得同步，漏一处就
   * 出现「池子里有卡、轮里没有」或者反过来。
   *
   * 重建时保留池子里原有的 `consecutiveCorrect` / `hasBeenShown`（连对进度在
   * 池子条目上显示）；池子里没有的卡按 `progress.streak` 起头。
   * `round` 为 `null`（没有进行中的一轮）时池子就是空的。
   */
  private syncPoolToRound(): void {
    // 先剔掉已经不属于这一轮的卡（题被删 / 在别处被标熟），目标跟着收敛
    const round = this.round
      ? pruneMemoryRound(this.round, (id) => this.isLearnable(id))
      : null;
    this.round = round;

    if (!round) {
      if (this.appState.activePool.length > 0) {
        this.appState = { ...this.appState, activePool: [] };
      }
      return;
    }

    const existing = new Map(
      this.appState.activePool.map((item) => [item.id, item]),
    );
    const activePool = memoryRoundRemaining(round).map((id) => {
      const previous = existing.get(id);
      if (previous) return previous;
      return {
        id,
        // 学到一半的卡要接着之前的连对次数数，不能从 0 开始
        consecutiveCorrect: this.progress[id]?.streak ?? 0,
        hasEverMistaken: false,
        hasBeenShown: false,
        lastSelectedRound: 0,
      };
    });
    this.appState = { ...this.appState, activePool };
  }

  /**
   * 往这一轮里补卡：**只在「每掌握一题就补一题」时补**（`lockRoundPool` 关掉）。
   *
   * 池子（= 轮里还没学完的卡）少于目标，就从候选里挑几道补进 `round.cardIds`。
   * 目标是开轮时定下的，**补卡不会把目标顶高**；`createMemoryRound` 已经保证
   * 「目标 ≤ 这一批的数量」，所以补卡只在「学出来一道、池子空出一个位」时发生。
   *
   * 补进来的卡同时排进本轮队列（否则它在池子里却永远不被抽到，队列一空本轮
   * 就误判成结束了）。
   *
   * 打开「每轮限定题数」时不补：这一批就是这一批，学完为止。
   */
  private refillRound(): void {
    const round = this.round;
    if (!round || this.memorySettings.lockRoundPool) return;

    const room = round.goal - memoryRoundRemaining(round).length;
    if (room <= 0) return;

    const picked = this.poolCandidates(new Set(round.cardIds)).slice(0, room);
    if (picked.length === 0) return;

    this.round = addMemoryRoundCards(
      round,
      picked.map((q) => q.id),
    );
    this.flow = appendQueue(
      this.flow,
      shuffle(picked.map((q) => q.id)),
    );
  }

  /**
   * 还能进池子的候选卡，按 `selectionMode` 排好序。
   *
   * `exclude` 是「已经在这一轮里」的 id（补卡时不该重复挑）。判据与首页的
   * `learnableCount` 完全一致：没学过的，或者学到一半的（`state === "learning"`）。
   */
  private poolCandidates(exclude: ReadonlySet<string>): MemoryQuestion[] {
    const candidates = this.questions.filter(
      (q) => !exclude.has(q.id) && this.isLearnable(q.id),
    );
    return this.appState.settings.selectionMode === "sequential"
      ? candidates
      : shuffle(candidates);
  }

  /**
   * 选下一题；队列空了就结束本次会话。
   *
   * **「这道卡还能不能出」只看会话事实，不看 `activePool`。**
   *
   *   - 复习：在 `review.reviewed`（今天已过关）里的跳过；
   *   - 学习：在 `round.masteredIds`（本轮已掌握）里的跳过；
   *   - 题目被删 / id 改了 → `lookupQuestion` 为空。
   *
   * 以前这里要求「id 必须还在 `activePool` 里」。可 `activePool` 在记忆模式是
   * **运行态**：不落盘（`save()` 永远写空池子）、合并结果里恒为空
   * （`mergeBankState` 有意置 `[]`）。于是任何一次「同步写回 → 重读盘上那份」
   * 都会把池子清空，队列里每一张卡都被判成"不在池子里"逐个丢弃——
   * 表现就是「刚点完『现在合并』，点『下一题』直接说今天复习完了」。
   *
   * 池子不是第二份真相，就不该拿它当出题判据。
   */
  selectNext(): void {
    const next = queueOf(this.flow)[0];
    if (next === undefined) {
      this.finishSession();
      return;
    }

    const settled =
      this.run === "reviewing"
        ? (reviewOf(this.flow)?.reviewed.includes(next) ?? false)
        : (this.round?.masteredIds.includes(next) ?? false);
    const question = settled ? null : this.lookupQuestion(next);

    if (!question) {
      this.flow = dropQueueHead(this.flow);
      this.selectNext();
      return;
    }

    this.flow = showCard(this.flow, question.id);
    this.presentationSeq += 1;
    this.selectedAnswers = [];
    this.resetCopyQuestionStatus();
    // 屏上停了哪一张也是会话的一部分：换设备 / 刷新后要能恢复到这里。
    this.save();
  }

  /**
   * 点一个自评（知道 / 模糊 / 忘记）并结算。
   *
   * UI 走这条；`selectedAnswers` 仍是那条「表单草稿」的公开入口（测试与键盘层
   * 也用它），两者最终都落到 `submit()` 的同一条转移上。
   */
  pick(rating: MemoryAnswerKind): void {
    if (this.showResult) return;
    this.selectedAnswers = [MEMORY_ANSWER_CODE[rating]];
    this.submit();
  }

  /** 记忆题型的「提交」= 用自评结果（知道 / 模糊 / 忘记）结算这一道卡。 */
  submit(): void {
    // 只有「题干页」收自评：答案页重复提交、首页提交都是空操作
    if (this.flow.card?.kind !== "asking") return;
    const question = this.currentQuestion;
    if (!question || this.selectedAnswers.length === 0) return;

    const kind = memoryAnswerKind(this.selectedAnswers[0]);
    const { tone, sound } = FEEDBACK_BY_KIND[kind];
    // 「模糊」不算答错：不计错、答案卡保持正常配色；但它也不是「知道」，
    // 所以反馈走自己的那一档（黄色氛围光 + warning 音），不折进 correct。
    const correct = tone !== "wrong";
    // 快照要在改 appState **之前**取：答案页的改判以它为起点重算
    this.flow = answerCard(this.flow, kind, correct, this.appState);
    // 记一笔「这一轮答过题」：退出时靠它判断这一轮动没动过（见 `dropUntouchedRound`）。
    // 只记学习流——复习的账在 `sessions.review` / `progress` 上，轮只属于学习。
    if (this.run === "learning" && this.round) {
      this.round = markMemoryRoundAnswered(this.round);
    }
    this.appState = this.applyMemoryAnswer(question, kind);
    this.save();

    this.deps.flash(tone);
    appSound.play(sound);
  }

  /**
   * 答案页的降级操作：把刚才的自评改判成更差的一档。
   *
   * 和刷题模式的「视作正确」是一对反向操作：
   *   - 刷题模式：答错 → 点它 → 改成答对
   *   - 记忆模式：点「知道」显示答案后发现自己没记住 → 点「模糊」/「记错了」
   *
   * 两者都基于判分前的快照重算，所以反复改判不会叠加。
   */
  private downgradeAnswer(kind: MemoryAnswerKind): void {
    const rewind = this.flow.card?.kind === "answered" ? this.flow.card.rewind : null;
    const question = this.currentQuestion;
    if (!rewind || !question) return;

    const { tone, sound } = FEEDBACK_BY_KIND[kind];
    const correct = tone !== "wrong";
    this.flow = reAnswer(this.flow, kind, correct, rewind);
    this.appState = this.applyMemoryAnswer(question, kind, rewind);
    this.save();
    this.deps.flash(tone);
    appSound.play(sound);
  }

  /** 「记错了」：改判成忘记（原来答「知道」或「模糊」时才可用）。 */
  markAsWrong(): void {
    if (this.answerKind === "forget") return;
    this.downgradeAnswer("forget");
  }

  /** 「模糊」：把刚才的「知道」改判成模糊（只有原答案是「知道」时可用）。 */
  markAsFuzzy(): void {
    if (this.answerKind !== "know") return;
    this.downgradeAnswer("fuzzy");
  }

  /** 下一题：结算当前卡片，推队列。 */
  advanceQuestionFlow(): void {
    const question = this.currentQuestion;
    if (!question) return;

    // 「这一下过不过关」与进度条答案页的投影共用同一判据（`settlesOnAdvanceOf`）：
    //   - 学习流：以 `progress[id].state` 为唯一真相（毕业时已转为 `"reviewing"`）；
    //   - 复习流：本轮连对到本轮目标次数（默认 1，答错后是 N），连对次数存在会话的
    //     `streaks` 里，所以退出 / 刷新 / 换设备后接着数。
    if (!settlesOnAdvanceOf(this.query, question.id)) {
      this.requeue();
      return;
    }

    if (this.run === "learning") {
      this.graduateInLearning(question.id);
      return;
    }

    // 连对达标 = 「这一轮复习完成」。它不等于「掌握」：
    //   - 本轮没失败过 → 正常推进掌握阶梯（走完 M → 已掌握）
    //   - 本轮失败过   → 阶梯已经归零并定在「明天」，本轮完成不再推进，
    //                    否则答错那道的间隔会被推成和答对一样（bug 根因）
    if (!this.failedThisRound.includes(question.id)) {
      this.appState = this.advanceMastery(question.id);
    }
    this.flow = clearReviewTarget(this.flow, question.id);
    this.flow = clearReviewStreak(this.flow, question.id);
    // 真正过关：进度条分子 +1（答错过的卡要等连对达标才走到这里）
    this.flow = addReviewed(this.flow, question.id);
    this.flow = addTouched(this.flow, question.id);
    this.save();
    this.dropCurrent();
  }

  /**
   * 学习模式：这一题学会了 → 记进本轮（`round.masteredIds`）、补一道新题进池子；
   * 本轮掌握数达到目标就结束这一轮。
   *
   * 注意这里**不再自己数 `roundMastered`**：已掌握是谁就是 `round.masteredIds`，
   * 计数由模型算（`memoryRoundDone`）。以前「计数 + 池子 + 这一批」是三份，
   * 谁忘同步谁就出错。
   */
  private graduateInLearning(id: string): void {
    if (this.round) {
      this.round = markMemoryRoundMastered(this.round, id);
    }

    // 出队 + 把队列里已经离开活动池的题清掉
    this.flow = dropQueueHead(this.flow);
    this.flow = retainInQueue(
      this.flow,
      new Set(this.appState.activePool.map((item) => item.id)),
    );

    // 补卡（「每掌握一题就补一题」时才会补）：新卡进池子，同时排进本轮队列
    // （`refillRound` 自己会把新卡排到队尾）
    this.refillRound();
    this.syncPoolToRound();

    if (this.round && isMemoryRoundComplete(this.round)) {
      this.finishLearningRound();
      return;
    }

    if (!this.memorySettings.lockRoundPool) {
      this.flow = replaceQueue(
        this.flow,
        pickNextLearningQueue(queueOf(this.flow), this.targetPerRound),
      );
    }
    // `selectNext()` 末尾会落盘一次，避免连续双写
    this.selectNext();
  }

  /**
   * 结束本轮学习。
   *
   * **正常情况下这里不会被提前调用**：`createMemoryRound` 保证「目标 ≤ 这一批
   * 能学出来的数量」，所以学到目标就正好把池子学空。两个 `exhausted` 分支是
   * 兜底（题库被改 / 这一批的卡在总览里被标熟 / 旧数据），分开说是因为文案不同：
   *   - `"bank"`：题库里没有更多新卡了
   *   - `"pool"`：本轮这一批（`lockRoundPool`）里的卡被搁下了
   *
   * 两种都不能报成功，否则用户会看到绿色的「本轮学习完成 · 已掌握 2 / 5 题」。
   */
  private finishLearningRound(exhausted: false | "bank" | "pool" = false): void {
    // 先把这一轮的两个数读出来，再把它丢掉（丢掉之后就只剩设置里的默认值了）
    const mastered = this.roundMastered;
    const target = this.targetPerRound;
    this.round = null;
    this.clearLearningSession();
    this.flow = finishRun();
    this.resetPoolRequeueOrder();
    this.selectedAnswers = [];
    this.appState = {
      ...this.appState,
      memory: this.memorySection(this.appState, {
        // 首页靠它把学习按钮降一档颜色（今天学过一轮了）
        learnedDay: dayKeyOf(this.now),
      }),
      // 一轮结束，池子跟着轮一起空掉：还没学完的卡都还没学（`state` 是
      // `undefined` 或 `learning`），下一轮开轮时照样会被挑中
      activePool: [],
    };
    this.save();

    if (exhausted && mastered < target) {
      this.deps.toast(
        "这一轮学完了",
        exhausted === "pool"
          ? `已掌握 ${mastered} / ${target} 题，本轮这一批就这些了。`
          : `已掌握 ${mastered} / ${target} 题，题库里没有更多新卡片了。`,
      );
      return;
    }

    this.deps.toast(
      "本轮学习完成",
      `已掌握 ${mastered} / ${target} 题。`,
      "success",
    );
    appSound.play("round-complete");
  }

  /**
   * 把当前这道排到队尾（学习流没连对够、复习流没补完连对时用）。
   *
   * 不收 id：要转的**永远是队头**，而队头就是屏上这一张（`card` 只可能指向
   * 队头）。以前收一个 id 却从不读它，等于留了个「传谁都行」的假参数。
   */
  private requeue(): void {
    const head = queueOf(this.flow)[0];
    if (head !== undefined) {
      this.poolRequeueSeq += 1;
      this.poolRequeueOrder = {
        ...this.poolRequeueOrder,
        [head]: this.poolRequeueSeq,
      };
    }
    this.flow = rotateQueue(this.flow);
    if (this.run === "learning" && !this.memorySettings.lockRoundPool) {
      this.flow = replaceQueue(
        this.flow,
        pickNextLearningQueue(queueOf(this.flow), this.targetPerRound),
      );
    }
    this.selectNext();
  }

  /**
   * 推进 FSRS 记忆稳定性：达到 `graduateDays` 阈值后变成「已掌握」，
   * level / streak / nextDue / FSRS 字段一起清零。
   */
  private advanceMastery(id: string): RuntimeState {
    const current = this.appState.memory?.progress[id];
    const item = current ?? createReviewProgress(this.now);
    const graduateDays = graduateDaysForSettings(
      this.memorySettings.graduateReviews,
      this.memorySettings.targetRetention,
    );
    const next = advanceReview(
      item,
      graduateDays,
      this.now,
      this.memorySettings.targetRetention,
    );
    return {
      ...this.appState,
      memory: this.writeProgress(this.appState, id, next),
      masteredIds:
        next.state === "mastered"
          ? [...new Set([...this.appState.masteredIds, id])]
          : this.appState.masteredIds,
    };
  }

  /** 出队。完成数不在这里数：复习看 `reviewedIds`，学习看 `round.masteredIds`。 */
  private dropCurrent(): void {
    this.flow = dropQueueHead(this.flow);
    this.selectNext();
  }

  // ── 状态变迁 ────────────────────────────────────────────────────────

  /**
   * 把一次自评写进 `RuntimeState`（并顺手改会话流里的复习记账）。
   *
   * - 学习流：知道 → 连对 +1，连对到 N 次就转「复习中」；忘记 → 连对清零
   * - 复习流：知道 → 只累加本轮连对次数（不动阶梯）；忘记 → 阶梯归零 + 本轮目标提到 N
   */
  private applyMemoryAnswer(
    question: Question,
    kind: MemoryAnswerKind,
    base: RuntimeState = this.appState,
  ): RuntimeState {
    if (this.run === "idle") return base;
    const result = applyMemoryAnswerTransition({
      run: this.run,
      questionId: question.id,
      kind,
      baseState: base,
      flow: this.flow,
      streakToLearn: this.streakToLearn,
      requiredStreak: this.requiredStreak,
      now: this.now,
      desiredRetention: this.memorySettings.targetRetention,
      savedSessions: this.savedSessions,
    });
    this.flow = result.flow;
    return result.state;
  }

  /**
   * 生成一份新的 `memory` 段：patch 里没写到的字段原样保留。
   *
   * 实现见 `sessionStore.memorySectionOf`——那一层是纯函数，和「屏上怎么跑」
   * 无关，单独拆出去之后这里只留一行委托。
   */
  private memorySection(
    base: RuntimeState,
    patch: Partial<MemoryStoredState>,
  ): MemoryStoredState {
    return memorySectionOf(base.memory, patch, this.savedSessions);
  }

  /**
   * 写一条进度，并原样保住 `memory` 段里的其它字段。
   *
   * **这里是进度写入的唯一收口，也是唯一盖修订戳的地方**（见 `src/lib/rev.ts`）。
   * 盖戳的基准取"本机见过的同一条卡的最大戳"（本地那份与本次要写的那份取大），
   * 计数逐个递增——**不读墙上时钟**，所以两台设备的钟谁快谁慢都不影响次序。
   *
   * 注意：**从云端拉回来 / 合并出来的那份不走这里**（`sync/apply` 直接落盘），
   * 否则两台设备各盖各的戳，同样的内容会算出不同状态，永远收敛不了。
   */
  private writeProgress(
    base: RuntimeState,
    id: string,
    progress: MemoryProgress,
  ): MemoryStoredState {
    return withProgress(base, id, progress, this.savedSessions);
  }

  private finishSession(): void {
    // 收尾报的是**今天过了几道**，与进度条同一个数（`reviewedIds` → 会话里的
    // `doneIds`）。以前这里读 `flow.run.completed`——那是「本次进入复习之后过了
    // 几道」，当天中途刷新 / 退出再进来会从 0 重数，总览里「标熟」的卡也不计，
    // 于是进度条显示 5 / 5、收尾却说「共复习 2 道」。两份来源必然对不上，
    // 所以那份计数已经删掉，别再把它加回来。
    const learned = this.reviewedIds.length;
    const run = this.run;

    // 学习轮池子空了（队列跟着空）就按「这一轮学完」收尾。
    //
    // 正常情况下**走不到这里**：目标 ≤ 这一批的数量（`createMemoryRound`），
    // 所以学到目标那一下 `graduateInLearning` 就把本轮收了。这里兜的是
    // 题库中途被改 / 这一批的卡在总览里被标熟 之类的外部变化。
    if (run === "learning") {
      const remaining = this.round ? memoryRoundRemaining(this.round) : [];
      if (remaining.length === 0) {
        this.finishLearningRound(this.newCount === 0 ? "bank" : "pool");
        return;
      }
      // 队列空了但本轮还有卡：重排仍在题库中的卡（自愈）
      const alive = remaining.filter((id) => this.questionsById.has(id));
      if (alive.length === 0) {
        this.finishLearningRound("bank");
        return;
      }
      this.flow = replaceQueue(this.flow, shuffle(alive));
      this.selectNext();
      return;
    }

    // 先把当前 flow 收进 `savedSessions`（留住 `doneIds`），再清 flow 一次性落盘
    this.savedSessions = this.buildSessions(this.savedSessions);
    this.flow = finishRun();
    this.resetPoolRequeueOrder();
    this.selectedAnswers = [];
    this.appState = { ...this.appState, activePool: [] };
    this.save();
    this.deps.toast(
      "本轮复习完成",
      `共复习 ${learned} 道卡片。`,
      "success",
    );
    appSound.play("round-complete");
  }

  // ── 设置（全局设置开关在基类） ──────────────────────────────────────

  /** 记忆模式的复习阶梯设置。 */
  updateMemorySettings(patch: Partial<MemoryBankSettings>): void {
    const next = sanitizeMemorySettings({
      ...this.memorySettings,
      ...patch,
    });
    this.appState = {
      ...this.appState,
      memory: this.memorySection(this.appState, { settings: next }),
    };
    this.save();
  }

  /** 按库设置（连对次数、顺序）。记忆模式的数量设置在 `roundTarget`。 */
  updateBankSettings(patch: {
    correctStreakToMaster?: number;
    selectionMode?: "random" | "sequential";
  }): void {
    this.appState = {
      ...this.appState,
      settings: sanitizeBankSettings({ ...this.appState.settings, ...patch }),
    };
    this.save();
  }

  /** 重置记忆模式进度（保留设置）；调试用的时间偏移一并清零。 */
  reset(): void {
    if (this.debugOffset !== 0) this.debugResetDays();
    // 先把答题流停掉再清会话：`exitSession` 的第一步会带着**当前 flow** 存一次
    // 快照，如果这会儿还在复习，那一份会被重新写成「今天过了一半」的会话，
    // 「重置后复习进度归零」就成了一句空话（真踩过）。
    this.flow = finishRun();
    this.selectedAnswers = [];
    this.appState = buildRuntimeState(this.questions, {
      ...createEmptyState(),
      activePool: [],
      settings: this.appState.settings,
      // 重置的墓碑戳：没有它，另一台设备同步时会把旧进度并集回来
      resetRev: nextRev(this.appState.resetRev ?? 0),
      memory: {
        progress: {},
        settings: this.memorySettings,
      },
    });
    // 本轮是题库级状态，换掉 appState 不会自动清：留着会让下一轮从旧的
    // 「已掌握 X / Y」接着数，只学几道就提前结束本轮。
    // 现在「清一轮」只有一句 `round = null`（以前要记得清四个字段）。
    this.round = null;
    this.savedSessions = undefined;
    // resetRev > 0，`exitSession()` 的 `persistOrRemove()` 会一次性落盘
    this.exitSession();
    appSound.play("progress-reset");
  }

  // ── 复制当前题目（沿用题型的 formatCopyText） ────────────────────────

  async copyCurrentQuestion(
    options: CopyQuestionOptions = {},
    pattern?: QuestionCopyPattern,
  ): Promise<CopyQuestionResult> {
    const question = this.currentQuestion;
    if (!question) return "unavailable";
    const typeDef = QUESTION_TYPES_LOGIC[question.type];
    if (!typeDef) return "unavailable";

    const context: QuestionCopyContext = {
      shuffledOptions: [],
      selectedAnswers: this.selectedAnswers,
      blankAnswerInputs: [],
    };
    const resolvedPattern =
      pattern ??
      (this.showResult
        ? QuestionCopyPattern.QuestionWithAnswer
        : QuestionCopyPattern.QuestionOnly);

    return this.copyToClipboard(
      question,
      typeDef,
      context,
      options,
      resolvedPattern,
      true,
    );
  }

  /**
   * 复制任意一道题（总览列表的复制按钮走这里）。
   *
   * 与 `QuizSession.copyQuestion` **同名同签名**（`options` + `pattern`），
   * 这样两个 session 都能直接喂给 `QuestionCopyStatusStore`。
   * `trackStatus` 为 `false`，避免总览复制覆盖主视图当前题的复制按钮状态。
   */
  async copyQuestion(
    question: Question,
    options: CopyQuestionOptions = {},
    pattern: QuestionCopyPattern = QuestionCopyPattern.QuestionWithAnswer,
  ): Promise<CopyQuestionResult> {
    const typeDef = QUESTION_TYPES_LOGIC[question.type];
    if (!typeDef) return "unavailable";

    const context: QuestionCopyContext = {
      shuffledOptions: [],
      selectedAnswers: [],
      blankAnswerInputs: [],
    };

    return this.copyToClipboard(
      question,
      typeDef,
      context,
      options,
      pattern,
      false,
    );
  }

  // ── 临时调试（删掉 devClock 时一并删除这三行 + 顶部 import） ────────

  /** 调试用：把「今天」往后推一天，用来检验复习到期。 */
  debugAddDay(): number {
    this.debugOffset = devAddDay();
    return this.debugOffset;
  }

  /** 调试用：当前已经快进了几天 */
  get debugDayOffset(): number {
    return this.debugOffset;
  }

  /** 调试用：清零快进天数 */
  debugResetDays(): void {
    devResetDays();
    this.debugOffset = 0;
  }

  // ── 进度备份（和刷题模式共用同一套编解码） ──────────────────────────
  // 导出 / 读剪贴板 / 二次确认都在基类，这里只回答「导入的状态怎么落到
  // 记忆模式的运行时状态上」。

  protected applyImportedState(state: StoredState): void {
    this.debugResetDays();
    this.appState = withSyncedMasteredIds(
      buildRuntimeState(this.questions, {
        ...state,
        activePool: [],
        // 导入是「整段覆盖」：盖一个戳，别让云端的旧进度在下次同步时并集回来
        resetRev: nextRev(this.appState.resetRev ?? 0),
        memory: state.memory ?? {
          progress: {},
          settings: this.memorySettings,
        },
      }),
    );
    // 备份里不带「本轮 / 今天」的短周期状态（见 AGENTS.md），所以导入后必须
    // 按新一轮重新开始：否则旧会话会叠到导入的进度上，几道就结束本轮。
    this.savedSessions = undefined;
    this.round = null;
    // 先把流归回首页再退出：否则 `exitSession()` 首行会把旧 `flow` 写回 `sessions`
    this.flow = finishRun();
    this.selectedAnswers = [];
    this.exitSession();
  }

  // ── 持久化 ──────────────────────────────────────────────────────────

  private save(): void {
    // 正在从盘上重读：盘上那份就是要写的东西，这时再写会把半成品（或刚被合并
    // 进来的结果）覆盖掉。见 `isReloading`。
    if (this.isReloading) return;
    saveState(this.bankId, this.storableState());
  }

  /**
   * 退出时的落盘：整份存档**没被动过**就删键，否则照常写。
   *
   * 「点开学了又退出」不该在盘上留下一个「已开始过」的空壳——那份里只有开轮
   * 时自己造的 `round` 与队列，一条进度都没有。删掉之后这个题库就是「刚导入、
   * 还没开始」：首页说「还有 N 道 · 每轮 M 道」，不是「接着上一轮 0 / 5」。
   *
   * **只有这里删**：`save()` 每次都这么判的话，`startLearning()` 刚写下的
   * 会话（「停在哪张卡」）会在第一道题答出来之前就消失，刷新页面直接回首页。
   */
  private persistOrRemove(): void {
    if (this.isReloading) return;
    const state = this.storableState();
    if (isUntouchedStoredState(state)) {
      removeStoredState(this.bankId);
      return;
    }
    saveState(this.bankId, state);
  }

  /**
   * 拼出「要落盘的那一份」，并把会话账本（`savedSessions` / 会话 id / rev）
   * 推进一格。
   *
   * 与 `save()` 分家是因为退出时要先看这一份**长什么样**再决定写不写（见
   * `persistOrRemove`），而不是写下去再判断。
   */
  private storableState(): StoredState {
    // 1. 把当前 flow 收成两份会话（没有进行中的会话就是 undefined）。
    const sessions = this.buildSessions(this.savedSessions);
    this.savedSessions = sessions;

    // 2. 整份交给 `saveState`：它内部有 `persistedState` 白名单（`pendingIds`
    //    这类运行期字段不会落盘），这里再手抄一遍字段清单只会多一处漏改点。
    return {
      ...this.appState,
      // 记忆模式的活动池是运行时投影：学习轮由 `round` 重建、复习队列由
      // `sessions.review` 恢复。落盘它会变成第二份真相（而且会和刷题模式的
      // `activePool` 同步语义打架），所以永远写空。
      activePool: [],
      masteredMistakes: this.appState.masteredMistakes ?? {},
      memory: this.memorySection(this.appState, { sessions }),
    };
  }

  /** 把 `this.round` + 当前 flow 收成学习会话（没有进行中的一轮时 undefined）。 */
  private buildLearningSession(
    previous: MemoryLearningSession | undefined,
  ): MemoryLearningSession | undefined {
    return buildLearningSessionOf({
      round: this.round,
      run: this.run,
      flow: this.flow,
      previous,
      now: this.now,
    });
  }

  /** 把当前复习 flow 收成今天的复习会话（不在复习时保留盘上那份）。 */
  private buildReviewSession(
    previous: MemoryReviewSession | undefined,
  ): MemoryReviewSession | undefined {
    return buildReviewSessionOf({
      run: this.run,
      flow: this.flow,
      previous,
      now: this.now,
    });
  }

  private buildSessions(
    previous: MemorySessionsState | undefined,
  ): MemorySessionsState | undefined {
    return buildSessions(
      this.buildLearningSession(previous?.learning),
      this.buildReviewSession(previous?.review),
    );
  }

  private clearLearningSession(): void {
    const next = { ...(this.savedSessions ?? {}) };
    delete next.learning;
    this.savedSessions = next.review ? next : undefined;
  }

  private loadState(
    stored: ReturnType<typeof loadStoredState>,
  ): RuntimeState {
    return loadMemoryState({
      stored,
      questions: this.questions,
      now: this.now,
    });
  }
}

/** 空复习记账的共享常量（避免每次读 getter 都新建对象）。 */
const EMPTY_REVIEW_TARGET: Readonly<Record<string, number>> = {};

function createEmptyState(): StoredState {
  return createEmptyStoredState(createDefaultBankSettings());
}
