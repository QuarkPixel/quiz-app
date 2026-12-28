/**
 * 记忆模式的**存储层**：把会话流收成可以落盘的会话、把盘上那份还原成运行时状态。
 *
 * 从 `MemorySession.svelte.ts` 拆出来的原因很直接：那个类同时管「屏上怎么跑」和
 * 「盘上长什么样」，两千多行里一半是在搬运字段。这一层是**纯函数**（除了读传入的
 * 参数），不碰 Svelte、不碰 localStorage、不发请求——所以它也是这一块里最该被
 * 单测盯住的地方。
 *
 * 两条不变式：
 *
 * 1. `memory` 段每次都是整体重建的，patch 没写到的字段原样保留。漏一个字段就会在
 *    下一次 `save()` 时把它抹掉（设置、本轮待办、今天学过一轮的标记都踩过）。
 * 2. 会话是**一条带 `rev` 的记录**，不是「当前这一屏」的快照。`buildLearningSession`
 *    的 `rev` 每次落盘都递增，这样同步层能判断「谁相对基准改过」。
 */

import type {
  MemoryLearningSession,
  MemoryProgress,
  MemoryReviewSession,
  MemoryRoundState,
  MemorySessionsState,
  MemoryStoredState,
  Question,
  RuntimeState,
  StoredState,
} from "@/types";
import { nextRev } from "@/lib/rev";
import { buildRuntimeState } from "@/store";
import { dayAnchor, dayKeyOf } from "./day";
import { diffDays, effectiveLastReview, effectiveStability } from "./algorithm";
import { fsrsRetrievability } from "./fsrs";
import { memoryRoundRemaining } from "./round";
import { appendUniqueIds, reconcileMemoryRound } from "./roundActions";
import {
  cardIdOf,
  isAnswered,
  queueOf,
  reviewOf,
  type MemoryCardRewind,
  type MemoryFlow,
} from "./flow";
import {
  createLearningSession,
  createReviewSession,
  createSessionId,
  normalizeSessions,
} from "./session";
import {
  createDefaultMemorySettings,
  sanitizeMemorySettings,
} from "./settings";
import { normalizeMemoryProgressMap } from "./normalize";

/** 会话流正在跑哪一档（`MemoryRun["kind"]`，不 import 类，避免类型环）。 */
type RunKind = MemoryFlow["run"]["kind"];

/**
 * 生成一份新的 `memory` 段：patch 里没写到的字段原样保留。
 *
 * `sessions` 只是「已经落盘的那一份」的占位，真正的会话由 `save()` 前一步算好、
 * 作为 patch 传进来——写进度时不能顺手把会话抹掉。
 */
export function memorySectionOf(
  current: MemoryStoredState | undefined,
  patch: Partial<MemoryStoredState>,
  savedSessions: MemorySessionsState | undefined,
): MemoryStoredState {
  return {
    progress: patch.progress ?? current?.progress ?? {},
    settings:
      patch.settings ?? current?.settings ?? createDefaultMemorySettings(),
    sessions: "sessions" in patch ? patch.sessions : savedSessions,
    learnedDay: "learnedDay" in patch ? patch.learnedDay : current?.learnedDay,
  };
}

/**
 * 写一条进度，并原样保住 `memory` 段里的其它字段。
 *
 * **这里是进度写入的唯一收口，也是唯一盖修订戳的地方**（见 `src/lib/rev.ts`）。
 * 盖戳的基准取「本机见过的同一条卡的最大戳」（本地那份与本次要写的那份取大），
 * 计数逐个递增——**不读墙上时钟**，所以两台设备的钟谁快谁慢都不影响次序。
 *
 * 注意：**从云端拉回来 / 合并出来的那份不走这里**（同步层直接落盘），
 * 否则两台设备各盖各的戳，同样的内容会算出不同状态，永远收敛不了。
 */
export function withProgress(
  base: RuntimeState,
  id: string,
  progress: MemoryProgress,
  savedSessions: MemorySessionsState | undefined,
): MemoryStoredState {
  const stamped: MemoryProgress = {
    ...progress,
    rev: nextRev(
      Math.max(base.memory?.progress?.[id]?.rev ?? 0, progress.rev ?? 0),
    ),
  };
  return memorySectionOf(
    base.memory,
    { progress: { ...(base.memory?.progress ?? {}), [id]: stamped } },
    savedSessions,
  );
}

/**
 * 将单张卡的判分前快照还原到**当前** `RuntimeState` 上（供答案页改判使用）。
 *
 * 只回退目标卡自身的 `progress[id]` 与 `activePool` 条目，完整保留答案页期间
 * 对其他卡片（如总览标熟/重学）、设置项或 UI 状态（如题池展开）的并发修改。
 */
export function restoreCardRuntimeState(
  current: RuntimeState,
  id: string,
  rewind: MemoryCardRewind,
  savedSessions: MemorySessionsState | undefined,
): RuntimeState {
  const nextProgress = { ...(current.memory?.progress ?? {}) };
  if (rewind.progress !== undefined) {
    nextProgress[id] = { ...rewind.progress };
  } else {
    delete nextProgress[id];
  }

  let activePool: RuntimeState["activePool"];
  if (rewind.poolItem !== undefined) {
    const restoredItem = { ...rewind.poolItem };
    const exists = current.activePool.some((item) => item.id === id);
    activePool = exists
      ? current.activePool.map((item) => (item.id === id ? restoredItem : item))
      : [...current.activePool, restoredItem];
  } else {
    activePool = current.activePool.filter((item) => item.id !== id);
  }

  return {
    ...current,
    activePool,
    memory: memorySectionOf(
      current.memory,
      { progress: nextProgress },
      savedSessions,
    ),
  };
}

/**
 * 让 `masteredIds` 与 `memory.progress` 保持一致。
 *
 * 记忆模式以 `progress[].state === "mastered"` 为准，`masteredIds` 只是它的投影
 * （导出文件名会数这个数量）。载入 / 导入进度时同步一次，免得出现「进度里明明有
 * 已掌握的卡，文件名却写 (0 of N)」这种自相矛盾。
 */
export function withSyncedMasteredIds(state: RuntimeState): RuntimeState {
  if (!state.memory) return state;
  const masteredIds = Object.entries(state.memory.progress)
    .filter(([, item]) => item.state === "mastered")
    .map(([id]) => id);
  return { ...state, masteredIds };
}

/**
 * 把「本轮 + 当前 flow」收成学习会话。
 *
 * 返回 `undefined` = 没有进行中的一轮（`round === null`）。
 * 会话的 `id` / `day` / `rev` 唯一来源是 `previous`（`savedSessions.learning`），
 * 每次落盘递增 `rev`，不再在会话类里平行维护三份影子字段。
 */
export function buildLearningSessionOf(params: {
  round: MemoryRoundState | null;
  run: RunKind;
  flow: MemoryFlow;
  previous: MemoryLearningSession | undefined;
  now: number;
}): MemoryLearningSession | undefined {
  const { round, previous, now } = params;
  if (!round) return undefined;

  const running = params.run === "learning";
  const sameRound =
    previous !== undefined &&
    previous.round.cardIds.join("\u0000") === round.cardIds.join("\u0000");

  const remaining = memoryRoundRemaining(round);
  const remainingSet = new Set(remaining);
  const queue = running
    ? queueOf(params.flow).filter((id) => remainingSet.has(id))
    : sameRound
      ? previous.queue.filter((id) => remainingSet.has(id))
      : [...remaining];
  // 补齐这一轮还没学、但会话里没有的卡（老数据 / 被剪枝过）
  const queueSet = new Set(queue);
  for (const id of remaining) {
    if (!queueSet.has(id)) {
      queueSet.add(id);
      queue.push(id);
    }
  }

  const currentId = running
    ? cardIdOf(params.flow)
    : previous?.currentId && queueSet.has(previous.currentId)
      ? previous.currentId
      : null;
  const answered = running ? isAnswered(params.flow) : false;

  const id = sameRound && previous ? previous.id : createSessionId();
  const day = sameRound && previous ? previous.day : dayKeyOf(now);
  const rev = nextRev(previous?.rev ?? 0);

  return createLearningSession({
    id,
    day,
    round,
    queue,
    currentId,
    answered,
    rev,
  });
}

/**
 * 把当前复习 flow 收成今天的复习会话。
 *
 * 不在复习时**保留盘上那份**（返回 `previous`）——「今天过了哪几道」是事实，
 * 不会因为退回首页就变回没过。
 */
export function buildReviewSessionOf(params: {
  run: RunKind;
  flow: MemoryFlow;
  previous: MemoryReviewSession | undefined;
  now: number;
}): MemoryReviewSession | undefined {
  if (params.run !== "reviewing") return params.previous;
  const review = reviewOf(params.flow);
  if (!review) return params.previous;

  const day = dayKeyOf(params.now);
  const rev = nextRev(params.previous?.rev ?? 0);

  const penalties =
    review.penalties && Object.keys(review.penalties).length > 0
      ? { ...review.penalties }
      : undefined;

  return {
    day,
    queue: [...queueOf(params.flow)],
    currentId: cardIdOf(params.flow),
    answered: isAnswered(params.flow),
    doneIds: [...review.reviewed],
    touchedIds: [...review.touched],
    targets: { ...review.target },
    failed: [...review.failed],
    streaks: { ...review.streaks },
    ...(penalties ? { penalties } : {}),
    rev,
  };
}

/** 把两份会话拼成 `memory.sessions`；都没有时返回 `undefined`（不留空壳）。 */
export function buildSessions(
  learning: MemoryLearningSession | undefined,
  review: MemoryReviewSession | undefined,
): MemorySessionsState | undefined {
  if (!learning && !review) return undefined;
  return {
    ...(learning ? { learning } : {}),
    ...(review ? { review } : {}),
  };
}

/**
 * 盘上那份 `StoredState` → 记忆模式的 `RuntimeState`。
 *
 * - 会话做结构净化，并丢掉题库里已不存在的卡；昨天的复习会话**不在这里丢**，
 *   `startReview` 会把它并进今天；
 * - 时钟偏快的设备可能写出未来日期，`learnedDay` 读到就收敛到今天，否则其他设备
 *   在到达那天之前都不会显示「今天学过」；
 * - 活动池不落盘：它是学习轮 / 复习队列的运行时投影。
 */
export function loadMemoryState(params: {
  stored: StoredState;
  questions: Question[];
  now: number;
}): RuntimeState {
  const { stored, questions, now } = params;
  const today = dayKeyOf(now);
  const validIds = new Set(questions.map((q) => q.id));
  const sessions = normalizeSessions(stored.memory?.sessions, validIds);
  const learned = stored.memory?.learnedDay;
  const memory = stored.memory
    ? {
        ...stored.memory,
        progress: normalizeMemoryProgressMap(stored.memory.progress),
        settings: sanitizeMemorySettings(stored.memory.settings),
        sessions,
        learnedDay: learned !== undefined && learned > today ? today : learned,
      }
    : { progress: {}, settings: createDefaultMemorySettings() };

  const runtime = buildRuntimeState(questions, {
    ...stored,
    activePool: [],
    memory,
  });

  // 将进行中的学习轮与当前题库、进度及 roundTarget 对齐：
  // 避免题库扩容、更新或修改每轮题数后旧轮次长期卡在过期的小分母（如 0 / 1）。
  let reconciledSessions = runtime.memory?.sessions;
  if (reconciledSessions?.learning && runtime.memory) {
    const learning = reconciledSessions.learning;
    const reconciled = reconcileMemoryRound({
      round: learning.round,
      questions,
      progress: runtime.memory.progress,
      roundTarget: runtime.memory.settings.roundTarget,
      lockRoundPool: runtime.memory.settings.lockRoundPool,
      selectionMode: runtime.settings.selectionMode,
      pendingSettleId: learning.answered ? learning.currentId : null,
    });
    const nextLearning = reconciled.round
      ? {
          ...learning,
          round: reconciled.round,
          queue: appendUniqueIds(learning.queue, reconciled.addedIds),
        }
      : undefined;
    reconciledSessions = buildSessions(nextLearning, reconciledSessions.review);
    runtime.memory = memorySectionOf(runtime.memory, {}, reconciledSessions);
  }

  return withSyncedMasteredIds(runtime);
}

/** 把某张卡放回队头（恢复「上次停在答案页」时用）；不在队列里就原样返回。 */
export function promoteToHead(
  queue: readonly string[],
  id: string | null,
): string[] {
  if (!id || !queue.includes(id)) return [...queue];
  return [id, ...queue.filter((other) => other !== id)];
}

/** 按盘上学习会话组装当前轮队列（供 `startLearning` 与 `reloadFromStorage` 共用）。 */
export function planLearningQueueFromDisk(params: {
  activePoolIds: readonly string[];
  stored: MemoryLearningSession | undefined;
  round: MemoryRoundState;
  resumable: boolean;
  shuffle: (ids: string[]) => string[];
}): string[] {
  const { activePoolIds, stored, round, resumable, shuffle } = params;
  const remaining = new Set(activePoolIds);
  let queue: string[];
  if (resumable && stored) {
    queue = stored.queue.filter((id) => remaining.has(id));
    const inQueue = new Set(queue);
    // 补上这一轮还没学、但队列里没有的卡（老数据 / 被剪枝过）
    for (const id of memoryRoundRemaining(round)) {
      if (remaining.has(id) && !inQueue.has(id)) {
        queue.push(id);
        inQueue.add(id);
      }
    }
  } else {
    queue = shuffle([...activePoolIds]);
  }
  if (resumable && stored?.currentId) {
    queue = promoteToHead(queue, stored.currentId);
  }
  return queue;
}

/** 计算复习卡当前的可提取性 R（越小越危急/逾期越久，应越早复习）。 */
function cardRetrievability(
  item: MemoryProgress | undefined,
  todayAnchor: number,
  now: number,
): number {
  if (!item || item.state !== "reviewing") return 1;
  const s = effectiveStability(item);
  const last = effectiveLastReview(item, now);
  const elapsed = Math.max(0, diffDays(last, todayAnchor));
  return fsrsRetrievability(elapsed, s);
}

/**
 * 将新队列按可提取性升序排列（最危急/逾期最久优先）；
 * 可提取性相同的卡先经过 `shuffle` 随机打散，避免每天固定顺序。
 */
function sortFreshByRetrievability(
  fresh: string[],
  progress: Readonly<Record<string, MemoryProgress>>,
  now: number,
  today: number,
  shuffle: (ids: string[]) => string[],
): string[] {
  const shuffled = shuffle(fresh);
  const todayAnchor = dayAnchor(today);
  const scores = new Map<string, number>();
  for (const id of shuffled) {
    scores.set(id, cardRetrievability(progress[id], todayAnchor, now));
  }
  return shuffled.sort((a, b) => {
    const diff = (scores.get(a) ?? 1) - (scores.get(b) ?? 1);
    return Math.abs(diff) < 1e-9 ? 0 : diff;
  });
}

/**
 * 按今天到期队列与盘上复习会话构建当前复习计划
 * （供 `startReview` 与 `reloadFromStorage` 共用）。
 */
export function planReviewSessionFromDisk(params: {
  today: number;
  todayIds: readonly string[];
  stored: MemoryReviewSession | undefined;
  bumpRevOnNewDay: boolean;
  shuffle: (ids: string[]) => string[];
  /** 可选：卡片进度与当前时间，用于新队列按可提取性升序排列。 */
  progress?: Readonly<Record<string, MemoryProgress>>;
  now?: number;
}): {
  todayIds: string[];
  sameDay: boolean;
  session: MemoryReviewSession;
} {
  const { today, todayIds, stored, bumpRevOnNewDay, shuffle, progress, now } =
    params;
  const sameDay = stored !== undefined && stored.day === today;

  // 盘上的顺序（仅同一天有意义）→ 补上今天新到期的（新的一天按可提取性升序 + 同分随机）→ 当前题回队头
  const allowed = new Set(todayIds);
  const prevQueue = sameDay ? (stored.queue ?? []) : [];
  const prevCurrentId = sameDay ? (stored.currentId ?? null) : null;
  const queue = prevQueue.filter((id) => allowed.has(id));
  const inQueue = new Set(queue);
  const fresh = todayIds.filter((id) => !inQueue.has(id));
  const orderedFresh = sameDay
    ? fresh
    : progress && now !== undefined
      ? sortFreshByRetrievability(fresh, progress, now, today, shuffle)
      : shuffle(fresh);
  queue.push(...orderedFresh);
  const orderedQueue = promoteToHead(queue, prevCurrentId);

  const session = createReviewSession({
    day: today,
    queue: orderedQueue,
    currentId: prevCurrentId,
    // 跨天：计数归零，卡片按常规到期重来
    answered: sameDay ? stored.answered : false,
    doneIds: sameDay ? stored.doneIds : [],
    touchedIds: sameDay ? stored.touchedIds : [],
    targets: sameDay ? stored.targets : {},
    failed: sameDay ? stored.failed : [],
    streaks: sameDay ? stored.streaks : {},
    ...(sameDay && stored.penalties ? { penalties: stored.penalties } : {}),
    rev: sameDay ? stored.rev : bumpRevOnNewDay ? nextRev(stored?.rev ?? 0) : 0,
  });

  return { todayIds: [...todayIds], sameDay, session };
}
