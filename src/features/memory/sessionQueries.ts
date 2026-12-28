/**
 * 记忆模式的**只读投影**：首页数字、进度条分子分母、今天还能复习几道。
 *
 * 这些查询以前是 `MemorySession` 上的 20 多个 getter，正文混在 2000 行里。
 * 它们有一个共同点：**只读**——输入是 `appState` / `flow` / `round` / 盘上会话，
 * 输出是一个数字或一个列表，不写任何字段。所以可以原样搬到纯函数里，
 * 类那边只剩一行委托。
 *
 * 为什么值得拆：这些数字是 UI 与「开始复习」共用的**同一份判据**。放在一处，
 * 改「到期怎么算」时不会出现「首页说 12 道、点进去说没有」那种各算各的。
 */

import type {
  DayKey,
  MemoryProgress,
  MemoryQuestion,
  MemoryReviewSession,
  MemoryRoundState,
  MemorySessionsState,
  RuntimeState,
} from "@/types";
import {
  formatPreviewInterval,
  graduateDaysForSettings,
  previewReviewIntervals,
  resetReview,
  reviewProgress,
  studyDay,
  type MemoryReviewIntervalPreviews,
} from "./algorithm";
import { createMemorySchedule, projectFutureReviewBuckets } from "./schedule";
import { addDayKeys, dayAnchor, dayKeyOf } from "./day";
import { memoryRoundDone, memoryRoundRemaining } from "./round";
import { activeRoundLearningIdsOf, memoryLearningStatusOf } from "./status";
import { queueOf, reviewOf, type MemoryFlow } from "./flow";
import { createDefaultMemorySettings } from "./settings";
import {
  getLearningLevelColor,
  type LearningSegment,
  type SegmentedProgress,
} from "@/features/quiz/learningProgress";

/** 投影需要的全部输入（都是只读的）。 */
export interface MemoryQueryInput {
  appState: RuntimeState;
  flow: MemoryFlow;
  questions: readonly MemoryQuestion[];
  now: number;
  round: MemoryRoundState | null;
  savedSessions: MemorySessionsState | undefined;
}

export const EMPTY_IDS: readonly string[] = [];

/** 每道题的复习阶梯。 */
function progressOf(input: MemoryQueryInput) {
  return input.appState.memory?.progress ?? {};
}

/** 记忆模式的按库设置。 */
function settingsOf(input: MemoryQueryInput) {
  return input.appState.memory?.settings ?? createDefaultMemorySettings();
}

/** 今天那一份复习会话；今天还没进过复习时是 null。 */
export function storedReviewTodayOf(
  input: MemoryQueryInput,
): MemoryReviewSession | null {
  const review = input.savedSessions?.review;
  if (!review || review.day !== dayKeyOf(input.now)) return null;
  return review;
}

/**
 * 「今天过了哪几道 / 一共几道」——**两个主人在同一份事实上接力**。
 *
 * - 复习轮跑着时，实时值长在会话流上（`flow.run.review`），跟着流一起走；
 * - 轮收尾后流回到 `idle`，那份就没了，但「今天过了这几道」是事实，
 *   还留在盘上（`sessions.review`），直到下一天开轮时换成新的一份。
 *
 * 分母**不读盘上的 `queue`**：那份队列是「上次开轮时排的计划」，跨天续做时
 * 可能留着已经被推到未来的卡（曾经出现「首页说 3 道、进度条 39 道」）。
 * 分母 = 今天已经过关的 + **今天还能复习的**（与首页 `reviewableCount`、
 * 「复习」入口的队列同一个判据 `reviewQueueTodayOf`）。
 */
export function reviewedTodayOf(
  input: MemoryQueryInput,
  schedule?: ReturnType<typeof createMemorySchedule>,
): {
  reviewed: readonly string[];
  total: number;
} {
  const live = reviewOf(input.flow);
  if (live) {
    return {
      reviewed: live.reviewed,
      total: live.reviewed.length + queueOf(input.flow).length,
    };
  }
  const stored = storedReviewTodayOf(input);
  if (!stored) return { reviewed: EMPTY_IDS, total: 0 };
  return {
    reviewed: stored.doneIds,
    total: stored.doneIds.length + reviewableCountOf(input, schedule),
  };
}

/** 今天**答过**的卡（含「忘记 / 模糊」）。 */
export function touchedTodayOf(input: MemoryQueryInput): readonly string[] {
  const live = reviewOf(input.flow);
  if (live) return live.touched;
  return storedReviewTodayOf(input)?.touchedIds ?? EMPTY_IDS;
}

/**
 * 今天仍然有效的「重新连对」要求：题目 id → 还要连对几次。
 *
 * 只认**今天**的会话：昨天答错留下的「还要连对 N 次」跨天就作废（那张卡今天
 * 按常规到期重来，答对一次即过）。时钟偏快读到的「未来」会话同理。
 */
export function retryTargetsTodayOf(
  input: MemoryQueryInput,
): Record<string, number> {
  const session = input.savedSessions?.review;
  if (!session || session.day !== dayKeyOf(input.now)) return {};

  const done = new Set(session.doneIds);
  const targets: Record<string, number> = {};
  for (const [id, target] of Object.entries(session.targets)) {
    if (done.has(id) || target < 1) continue;
    const item = progressOf(input)[id];
    if (item?.state === "reviewing") targets[id] = target;
  }
  return targets;
}

/**
 * 今天这一轮的复习队列：**到期的 + 还没补完连对的**。
 *
 * 刻意**不看** `doneIds`：那份清单只回答「进度条现在是多少」，不回答「这道卡
 * 今天还能不能练」。到期就得能复习——今天的卡今天想再过一遍是正常需求，
 * 分母会跟着长。
 *
 * **这是「今天要复习哪些卡」的唯一判据**：首页数字、复习入口的队列、进度条
 * 分母都从它出。盘上的 `sessions.review.queue` 只是「上次排的顺序 / 停在哪」，
 * 不是计划本身——曾经把它当计划，于是跨天续做时越滚越大，首页说 3 道、
 * 进度条却是 39 道。
 */
/**
 * 今日已占用排班槽位的卡片数（已完成 + 今日已降级待补连对）。
 *
 * 这两类卡的 `nextDue` 都已被推到未来（`lastReview === today`），但仍属于今日原本任务；
 * 传入排班器阶段一冻结第 0 天槽位，确保今日内作答、降级或新学卡片不会把未来卡拽回今天。
 */
export function reviewOccupiedSlotsOf(input: MemoryQueryInput): number {
  const live = reviewOf(input.flow);
  if (live) {
    const occupied = new Set<string>(live.reviewed);
    for (const id of live.failed) {
      occupied.add(id);
    }
    return occupied.size;
  }
  const stored = storedReviewTodayOf(input);
  if (!stored) return 0;
  const occupied = new Set<string>(stored.doneIds);
  for (const id of Object.keys(retryTargetsTodayOf(input))) {
    occupied.add(id);
  }
  return occupied.size;
}

export function reviewQueueTodayOf(
  input: MemoryQueryInput,
  schedule = createMemorySchedule(
    progressOf(input),
    input.now,
    reviewOccupiedSlotsOf(input),
  ),
): MemoryQuestion[] {
  // 答错后还没补完连对的卡：它们已经不在「到期」里了（`nextDue` 被推到明天），
  // 但仍留在本轮（今天），否则「答错后必须连对 N 次」一出会话就没了
  const retryTargets = retryTargetsTodayOf(input);
  const due: MemoryQuestion[] = [];
  const retryQuestions: MemoryQuestion[] = [];

  for (let i = 0; i < input.questions.length; i += 1) {
    const q = input.questions[i];
    if (schedule.isDueToday(q.id)) {
      due.push(q);
    } else if (retryTargets[q.id] !== undefined) {
      retryQuestions.push(q);
    }
  }

  return retryQuestions.length > 0 ? due.concat(retryQuestions) : due;
}

/** 今日到期待复习数量（与「预计待复习」及复习队列同口径）。 */
export function dueCountOf(
  input: MemoryQueryInput,
  schedule = createMemorySchedule(
    progressOf(input),
    input.now,
    reviewOccupiedSlotsOf(input),
  ),
): number {
  return schedule.dueCount(input.questions);
}

/** 今天还没补完的「答错后重新连对」数量。 */
export function pendingRetryCountOf(input: MemoryQueryInput): number {
  const targets = retryTargetsTodayOf(input);
  if (Object.keys(targets).length === 0) return 0;
  return input.questions.filter((q) => targets[q.id] !== undefined).length;
}

/** 今天可以进入复习的卡片数（到期的 + 还没补完连对的，去掉今天已过关的）。 */
export function reviewableCountOf(
  input: MemoryQueryInput,
  schedule?: ReturnType<typeof createMemorySchedule>,
): number {
  const done = new Set(storedReviewTodayOf(input)?.doneIds ?? []);
  return reviewQueueTodayOf(input, schedule).filter((q) => !done.has(q.id))
    .length;
}

/** 未来单日的待复习量预报。 */
export interface ReviewForecastDay {
  /** 相对今天的天数偏移：0 = 今天，1 = 明天，…，6 = 6 天后 */
  offset: number;
  /** 学习日（YYYYMMDD，按凌晨 5 点换日） */
  dayKey: DayKey;
  /** 星期几（0 = 周日，1 = 周一，…，6 = 周六） */
  weekday: number;
  /** 当天预计需要复习的总题数（今天含已完成，不扣减已复习数量） */
  count: number;
  /** 当天已完成复习的题数（仅 offset === 0 有值，其余为 0） */
  done: number;
}

/**
 * 今日原本需要复习的总题数与已完成数。
 *
 * 与 `reviewedTodayOf` 共用同一份真相（实时会话流 `flow.run.review` 或盘上
 * 今日复习记录 `sessions.review.doneIds`），并在今天尚未进入复习时回退到
 * `reviewableCountOf`：即便今天已经复习了一部分或全部完成，总数仍保持原本题量。
 */
export function todayReviewSummaryOf(
  input: MemoryQueryInput,
  schedule?: ReturnType<typeof createMemorySchedule>,
): {
  total: number;
  done: number;
} {
  const { reviewed, total } = reviewedTodayOf(input, schedule);
  if (total > 0 || reviewed.length > 0) {
    return { total: Math.max(total, reviewed.length), done: reviewed.length };
  }
  return { total: reviewableCountOf(input, schedule), done: 0 };
}

/**
 * 近 `days` 日（默认 7 日，含今天）的每日预计待复习量。
 *
 * - 第 0 天（今天）：取 `todayReviewSummaryOf`，保留今日原本总数，不扣除今天已复习的题；
 * - 第 1..days-1 天：经 `projectFutureReviewBuckets` 按「每日将当日待复习卡片标为『知道』」
 *   沿 FSRS-5 与全局负载均衡逐日顺延推算，包含窗口内再次到期的后续复习；
 * - 每天的星期由 `dayAnchor(addDayKeys(dayKeyOf(now), offset))` 计算，严格遵守凌晨 5 点换日。
 */
export function reviewForecastOf(
  input: MemoryQueryInput,
  days = 7,
  schedule = createMemorySchedule(
    progressOf(input),
    input.now,
    reviewOccupiedSlotsOf(input),
  ),
): ReviewForecastDay[] {
  const count = Math.max(1, Math.floor(days));
  const todayKey = dayKeyOf(input.now);

  const buckets = projectFutureReviewBuckets(
    progressOf(input),
    input.questions,
    input.now,
    count,
    settingsOf(input),
    schedule,
  );
  const todaySummary = todayReviewSummaryOf(input, schedule);
  buckets[0] = todaySummary.total;

  return Array.from({ length: count }, (_, offset) => {
    const dayKey = addDayKeys(todayKey, offset);
    const weekday = new Date(dayAnchor(dayKey)).getDay();
    return {
      offset,
      dayKey,
      weekday,
      count: buckets[offset],
      done: offset === 0 ? todaySummary.done : 0,
    };
  });
}

/** 当前学习轮中尚未学会的卡片 id 集合。 */
export function activeLearningIdsOf(
  input: MemoryQueryInput,
): ReadonlySet<string> {
  return activeRoundLearningIdsOf(input.round, progressOf(input));
}

function countProgressByState(
  input: MemoryQueryInput,
  state: "reviewing" | "mastered",
): number {
  const progress = progressOf(input);
  let count = 0;
  for (const id in progress) {
    if (progress[id].state === state) count += 1;
  }
  return count;
}

/** 没学过的卡有几道（既无进度、也不在当前学习轮中）。 */
export function newCountOf(input: MemoryQueryInput): number {
  const progress = progressOf(input);
  const activeIds = activeLearningIdsOf(input);
  let count = 0;
  for (let i = 0; i < input.questions.length; i += 1) {
    const id = input.questions[i].id;
    if (
      memoryLearningStatusOf(progress[id], activeIds.has(id)) === "unlearned"
    ) {
      count += 1;
    }
  }
  return count;
}

/** 复习中的卡有几道。 */
export function reviewingCountOf(input: MemoryQueryInput): number {
  return countProgressByState(input, "reviewing");
}

/** 学习中的卡有几道（已进入当前学习轮未学会，或已有 learning 进度）。 */
export function learningCountOf(input: MemoryQueryInput): number {
  const progress = progressOf(input);
  const activeIds = activeLearningIdsOf(input);
  let count = 0;
  for (let i = 0; i < input.questions.length; i += 1) {
    const id = input.questions[i].id;
    if (
      memoryLearningStatusOf(progress[id], activeIds.has(id)) === "learning"
    ) {
      count += 1;
    }
  }
  return count;
}

/** 已掌握的卡有几道。 */
export function masteredCountOf(input: MemoryQueryInput): number {
  return countProgressByState(input, "mastered");
}

/** 「学习新的题目」还能学几道：没学过的 + 学到一半的。 */
export function learnableCountOf(input: MemoryQueryInput): number {
  return newCountOf(input) + learningCountOf(input);
}

/** 这道卡还能学吗（没学过，或者学到一半）。与 `poolCandidates` 同一份判据。 */
export function isLearnableOf(input: MemoryQueryInput, id: string): boolean {
  const item = progressOf(input)[id];
  return item === undefined || item.state === "learning";
}

/**
 * 学到一半（这一轮还有没学完的卡），下次点「学习新的题目」接着继续。
 *
 * 判据是**轮模型里还剩几道能学的**，不是「池子里有没有条目」——池子只是轮的
 * 投影，复习期间它还被借去当到期队列了。
 */
export function hasOngoingRoundOf(input: MemoryQueryInput): boolean {
  const round = input.round;
  if (!round) return false;
  const pendingSettleId =
    input.flow.run.kind === "learning" && input.flow.card?.kind === "answered"
      ? input.flow.card.id
      : input.savedSessions?.learning?.answered
        ? input.savedSessions.learning.currentId
        : null;
  return memoryRoundRemaining(round).some(
    (id) => isLearnableOf(input, id) || id === pendingSettleId,
  );
}

/** 今天是否已经学完过一轮（`memory.learnedDay` 是不是今天）。 */
export function learnedTodayOf(input: MemoryQueryInput): boolean {
  const learned = input.appState.memory?.learnedDay;
  return learned !== undefined && learned === dayKeyOf(input.now);
}

/**
 * 本轮学习目标（题）：有进行中的一轮就用那一轮对齐后的目标；
 * 没有就用设置里的 `roundTarget`。
 */
export function targetPerRoundOf(input: MemoryQueryInput): number {
  if (input.round) return input.round.goal;
  return Math.max(1, settingsOf(input).roundTarget);
}

/** 本轮已经掌握了几道。 */
export function roundMasteredOf(input: MemoryQueryInput): number {
  return input.round ? memoryRoundDone(input.round) : 0;
}

/** 首页「学习新的题目」这次会学几道。 */
export function nextBatchSizeOf(input: MemoryQueryInput): number {
  return Math.min(learnableCountOf(input), targetPerRoundOf(input));
}

/** 记忆模式进度条的三态投影（与跨模式 `SegmentedProgress` 同构）。 */
export type MemoryRoundProgress = SegmentedProgress;

/**
 * 这张卡点「下一题」时会不会**过关**（学习：记入本轮已掌握；复习：记入今天已过关）。
 *
 * 这是「下一题」结算分支（`advanceQuestionFlow`）与进度条投影共用的**唯一判据**：
 *   - 学习流：`progress[id].state` 已离开 `learning`（判分时连对达标即转为复习中）；
 *   - 复习流：本轮连对已达本轮目标（默认 1，降级后为 N）。
 */
export function settlesOnAdvanceOf(
  input: MemoryQueryInput,
  id: string,
): boolean {
  switch (input.flow.run.kind) {
    case "idle":
      return false;
    case "learning": {
      const state = progressOf(input)[id]?.state;
      return state === "reviewing" || state === "mastered";
    }
    case "reviewing": {
      const review = input.flow.run.review;
      const target = review.target[id] ?? 1;
      const streak = review.streaks[id] ?? 0;
      return streak >= target;
    }
  }
}

/**
 * 答案页上「已判过关、等待点下一题结算」的那张卡。
 *
 * 判分那一刻长期进度 / 轮内连对已经写入，但「本轮已掌握 / 今天已过关」要等点
 * 「下一题」才记账。进度条若只读后者，这张卡会先从中间色带消失、再在下一题时
 * 才变绿，中间露出一瞬灰色。所以进度条把它直接算进 `done`。
 */
function settlingCardOf(
  input: MemoryQueryInput,
  expectedRun: "learning" | "reviewing",
): string | null {
  if (input.flow.run.kind !== expectedRun) return null;
  const card = input.flow.card;
  if (card?.kind !== "answered") return null;
  return settlesOnAdvanceOf(input, card.id) ? card.id : null;
}

function buildSegmentsFromLevels(
  levels: readonly number[],
  maxLevel: number,
): LearningSegment[] {
  if (levels.length === 0) return [];
  const normalizedMax = Math.max(1, maxLevel);
  const counts = new Array<number>(normalizedMax).fill(0);
  for (let i = 0; i < levels.length; i += 1) {
    const level = levels[i];
    const clamped =
      level < 1 ? 1 : level > normalizedMax ? normalizedMax : level;
    counts[clamped - 1] += 1;
  }
  const total = levels.length;
  const segments = new Array<LearningSegment>(normalizedMax);
  for (let index = 0; index < normalizedMax; index += 1) {
    const level = index + 1;
    segments[index] = {
      level,
      color: getLearningLevelColor(level, normalizedMax),
      widthPercent: (counts[index] / total) * 100,
    };
  }
  return segments;
}

/**
 * 学习轮的三态进度：
 *   - `done`（绿）：本轮已掌握
 *   - `seen`（黄/渐变）：本轮已答过但尚未掌握（`progress[id].state === "learning"`）
 *   - 其余（灰）：本轮从未答过的新卡
 */
export function learningRoundProgressOf(
  input: MemoryQueryInput,
): MemoryRoundProgress {
  if (!input.round) {
    return { done: 0, seen: 0, total: nextBatchSizeOf(input), segments: [] };
  }

  const total = input.round.goal;
  const settling = settlingCardOf(input, "learning");
  const done = Math.min(
    memoryRoundDone(input.round) + (settling === null ? 0 : 1),
    total,
  );
  const remainingSlots = Math.max(0, total - done);
  const progress = progressOf(input);
  const maxLevel = Math.max(1, input.appState.settings.correctStreakToMaster);

  const seenLevels: number[] = [];
  for (const id of memoryRoundRemaining(input.round)) {
    const item = progress[id];
    if (item?.state !== "learning") continue;
    const streak = Math.max(0, item.streak);
    seenLevels.push(Math.max(1, maxLevel - streak));
  }

  const seen = Math.min(seenLevels.length, remainingSlots);
  return {
    done,
    seen,
    total,
    segments:
      seen > 0
        ? buildSegmentsFromLevels(seenLevels.slice(0, seen), maxLevel)
        : [],
  };
}

function remainingLevelForTarget(
  streak: number,
  target: number,
  maxLevel: number,
): number {
  if (target === maxLevel) {
    return Math.min(maxLevel, Math.max(1, target - streak));
  }
  const ratio = Math.min(1, Math.max(0, streak / target));
  return Math.min(maxLevel, Math.max(1, Math.round((1 - ratio) * maxLevel)));
}

/**
 * 复习轮的三态进度：
 *   - `done`（绿）：今天已过关（首次即答对且目标为 1 的卡直接进 `done`，跳过中间态）
 *   - `seen`（黄/渐变）：今天已答过（模糊/忘记或连对未达标）且仍在复习队列中的卡
 *   - 其余（灰）：今天尚未答过的待复习卡
 */
export function reviewRoundProgressOf(
  input: MemoryQueryInput,
): MemoryRoundProgress {
  const { reviewed, total: rawTotal } = reviewedTodayOf(input);
  const settling = settlingCardOf(input, "reviewing");
  const done =
    reviewed.length +
    (settling !== null && !reviewed.includes(settling) ? 1 : 0);
  const total = Math.max(rawTotal, done);
  if (total === 0) {
    return { done: 0, seen: 0, total: reviewableCountOf(input), segments: [] };
  }

  const doneSet = new Set(reviewed);
  if (settling !== null) doneSet.add(settling);
  const touchedSet = new Set(touchedTodayOf(input));
  const live = reviewOf(input.flow);
  const stored = storedReviewTodayOf(input);

  const activeIds = live
    ? queueOf(input.flow)
    : reviewQueueTodayOf(input)
        .map((q) => q.id)
        .filter((id) => !doneSet.has(id));
  const targets = live ? live.target : (stored?.targets ?? {});
  const streaks = live ? live.streaks : (stored?.streaks ?? {});
  const defaultMaxLevel = Math.max(
    1,
    input.appState.settings.correctStreakToMaster,
  );

  const seenEntries: Array<{ streak: number; target: number }> = [];
  let maxLevel = defaultMaxLevel;
  for (const id of activeIds) {
    if (doneSet.has(id) || !touchedSet.has(id)) continue;
    const target = Math.max(1, targets[id] ?? 1);
    const streak = Math.max(0, streaks[id] ?? 0);
    // 已达标却不在答案页的卡（如刷新后停在题干页）等「下一题」结算，不计入中间态
    if (streak >= target) continue;
    seenEntries.push({ streak, target });
    if (target > maxLevel) maxLevel = target;
  }

  const remainingSlots = Math.max(0, total - done);
  const seen = Math.min(seenEntries.length, remainingSlots);
  const seenLevels = seenEntries
    .slice(0, seen)
    .map((entry) =>
      remainingLevelForTarget(entry.streak, entry.target, maxLevel),
    );
  return {
    done,
    seen,
    total,
    segments: seen > 0 ? buildSegmentsFromLevels(seenLevels, maxLevel) : [],
  };
}

/** 复习中卡片按对数稳定进度分成的色阶数量（1=最接近已掌握的绿端，N=刚进复习） */
export const MEMORY_REVIEW_BUCKETS = 6;
/** 记忆模式进度条总层级数（复习色阶 + 学习中层级） */
export const MEMORY_PROGRESS_MAX_LEVEL = MEMORY_REVIEW_BUCKETS + 1;

/** 将记忆模式单张非已掌握卡片映射到进度条层级（1..MEMORY_PROGRESS_MAX_LEVEL）。 */
export function memoryCardProgressLevel(
  item: MemoryProgress,
  graduateDays: number,
): number {
  if (item.state !== "reviewing") return MEMORY_PROGRESS_MAX_LEVEL;
  const ratio = reviewProgress(item, graduateDays);
  return Math.min(
    MEMORY_REVIEW_BUCKETS,
    Math.max(1, Math.round((1 - ratio) * (MEMORY_REVIEW_BUCKETS - 1)) + 1),
  );
}

/**
 * 整个题库的学习进度条：
 *   - `done`（绿段）：`mastered` 已彻底掌握的题
 *   - `seen`（绿→黄渐变色块）：已开始学习（`reviewing` 按阶梯从绿到黄，`learning` 在最暖黄色端）
 *   - 其余（透明，透出按钮底色）：未学习
 */
export function bankLearningProgressOf(
  input: MemoryQueryInput,
): MemoryRoundProgress {
  const total = input.questions.length;
  if (total === 0) return { done: 0, seen: 0, total: 0, segments: [] };

  const progress = progressOf(input);
  const activeIds = activeLearningIdsOf(input);
  const memSettings = settingsOf(input);
  const graduateDays = graduateDaysForSettings(
    memSettings.graduateReviews,
    memSettings.targetRetention,
  );

  let done = 0;
  const seenLevels: number[] = [];

  for (const question of input.questions) {
    const item = progress[question.id];
    const status = memoryLearningStatusOf(item, activeIds.has(question.id));
    if (status === "unlearned") continue;
    if (status === "mastered") {
      done += 1;
    } else if (item) {
      seenLevels.push(memoryCardProgressLevel(item, graduateDays));
    } else {
      seenLevels.push(MEMORY_PROGRESS_MAX_LEVEL);
    }
  }

  return {
    done,
    seen: seenLevels.length,
    total,
    segments:
      seenLevels.length > 0
        ? buildSegmentsFromLevels(seenLevels, MEMORY_PROGRESS_MAX_LEVEL)
        : [],
  };
}

/**
 * 当前屏上这张卡在复习模式下三档自评（「忘记 / 模糊 / 知道」）对应的下次间隔预览。
 *
 * - 答案页按判分前快照（`rewind` / `rewindReview`）投影，避免改判前已写入的进度污染预览；
 * - 本轮已降级过的卡与 `applyMemoryAnswerTransition` / `advanceMastery` 同口径：
 *   「知道 / 模糊」不再改动长期进度，「忘记」仅在原降级为「模糊」时按入轮基准重算。
 */
export function reviewIntervalPreviewOf(
  input: MemoryQueryInput,
): MemoryReviewIntervalPreviews | null {
  if (input.flow.run.kind !== "reviewing" || !input.flow.card) return null;
  const card = input.flow.card;
  const id = card.id;
  const baseProgress =
    card.kind === "answered"
      ? card.rewind.progress
      : input.appState.memory?.progress[id];
  if (!baseProgress || baseProgress.state !== "reviewing") return null;

  const settings = settingsOf(input);
  const today = studyDay(input.now);

  const wasFailed =
    card.kind === "answered"
      ? (card.rewind.review?.wasFailed ??
        input.flow.run.review.failed.includes(id))
      : input.flow.run.review.failed.includes(id);

  if (!wasFailed) {
    return previewReviewIntervals(baseProgress, settings, input.now);
  }

  const currentLabel = formatPreviewInterval(baseProgress, today);
  const existingPenalty =
    card.kind === "answered"
      ? card.rewind.review?.penalty
      : input.flow.run.review.penalties?.[id];
  const forgetLabel =
    existingPenalty?.kind === "fuzzy"
      ? formatPreviewInterval(
          resetReview(
            existingPenalty.base,
            input.now,
            1,
            settings.targetRetention,
          ),
          today,
        )
      : currentLabel;

  return {
    forget: forgetLabel,
    fuzzy: currentLabel,
    know: currentLabel,
  };
}
