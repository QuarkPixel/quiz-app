/**
 * 记忆模式的「会话流」——一个显式状态机。
 *
 * 以前这一屏的状态散在十个字段里：
 *
 *   `run` / `queue` / `completed` / `reviewTarget` / `reviewedIds` / `reviewTotal` /
 *   `failedThisRound` / `currentQuestion` / `showResult` / `answerKind` / `isCorrect`
 *   （外加只在判分后才有的 `preSubmitState`）
 *
 * 它们能拼出几百种组合，而真实存在的画面只有这些：
 *
 * ```
 *   首页        run = idle          屏上没有卡
 *   学习 · 题干  run = learning      屏上一张卡，等「知道 / 模糊 / 忘记」
 *   学习 · 答案  run = learning      同一张卡 + 答案页（可以改判）
 *   复习 · 题干  run = reviewing     同上，但记账的是复习那一套
 *   复习 · 答案  run = reviewing
 * ```
 *
 * 于是拆成三个正交的维度，每个维度都是判别联合：
 *
 *   - **run**：跑的是哪一档（首页 / 学习 / 复习），各自带自己的队列与计数。
 *     复习那一档额外带一份 `MemoryReviewRun`（进度条分子分母、本轮连对目标、
 *     本轮降级过的卡）——这些只在复习时才有意义，所以**长在复习这一支上**，
 *     不再是一堆「平时恒为空、复习时才用」的平行字段。
 *   - **card**：屏上那张卡与它的作答阶段（题干 / 答案）。`null` = 屏上没有卡。
 *   - **round**：**不在这里**。学习轮是题库级的持久状态（`StoredState.round`），
 *     复习时也照样留着（回到学习要接着学），所以它不属于「这一次会话」。
 *
 * 两条不变式（由构造保证，不靠调用方自觉）：
 *   1. `run.kind === "idle"` ⇔ `card === null`；
 *   2. `card.kind === "answered"` 才带 `rating` / `rewind`——「没判分却有对错」
 *      在类型上不成立。
 */

import type {
  ActivePoolItem,
  MemoryProgress,
  MemoryReviewPenalty,
} from "@/types";
import type { MemoryAnswerKind } from "@/quiz/types/memory/logic";
import { selectWeightedId, type WeightedPoolItem } from "@/algorithm";

export type { MemoryReviewPenalty };

/** 复习轮的记账：本轮连对目标 + 过关 / 碰过 + 轮内连对 + 本轮降级过的卡。 */
export interface MemoryReviewRun {
  /** 这道卡本轮还要连对几次（默认 1；答错 / 模糊后提到 N）。 */
  target: Record<string, number>;
  /** 今天已经**过关**的卡（连对达标；进度条分子）。 */
  reviewed: string[];
  /** 今天**答过**的卡（含忘记 / 模糊；只用于统计，不等过关）。 */
  touched: string[];
  /**
   * 本轮被降级过的卡（「忘记」→ FSRS Again；「模糊」→ FSRS Hard）。
   *
   * 它们本轮连对达标时**不允许**再推进稳定性：本轮已经结算过降级，
   * 再推进就等于「答错那道和一次答对那道拿到同样的间隔」。
   */
  failed: string[];
  /**
   * 本轮每张卡已经连对几次。
   *
   * 以前借用 `MemoryProgress.streak`，可那个字段在载入时会被归零
   * （`normalizeMemoryProgress` 对复习中的卡把 streak 清掉），
   * 于是「退出再进来」永远从 0 开始数。现在它是会话自己的字段，
   * 跟着 `sessions.review.streaks` 一起落盘。
   */
  streaks: Record<string, number>;
  /**
   * 本轮每张卡的降级基准快照与最严重档位（`fuzzy` < `forget`）。
   * 同一次复习中同一张卡多次出现时，只按本轮最严重的一次从 `base` 结算一次长期进度，
   * 不把短时重学里的反复卡壳叠加成多次长期遗忘惩罚。
   */
  penalties?: Record<string, MemoryReviewPenalty>;
}

/** 正在跑哪一档。 */
export type MemoryRun =
  | { kind: "idle" }
  | { kind: "learning"; queue: string[] }
  | { kind: "reviewing"; queue: string[]; review: MemoryReviewRun };

/** 单张卡的判分前复习记账快照（只还原目标卡自身，不覆盖并发修改的其他卡）。 */
export interface MemoryCardReviewRewind {
  target: number | undefined;
  streak: number | undefined;
  wasFailed: boolean;
  wasTouched: boolean;
  penalty: MemoryReviewPenalty | undefined;
}

/** 单张卡的判分前状态快照（只还原目标卡自身，不覆盖并发修改的其他卡/设置/UI）。 */
export interface MemoryCardRewind {
  /** 判分前 `memory.progress[id]` 的克隆；新卡为 `undefined`。 */
  progress: MemoryProgress | undefined;
  /** 判分前 `activePool` 中该卡的条目快照（若存在）。 */
  poolItem: ActivePoolItem | undefined;
  /** 判分前复习记账中该卡自身的条目（仅复习流存在）。 */
  review?: MemoryCardReviewRewind;
}

/** 屏上的那张卡。 */
export type MemoryCard =
  | { kind: "asking"; id: string }
  | {
      kind: "answered";
      id: string;
      rating: MemoryAnswerKind;
      correct: boolean;
      /**
       * 判分前该张卡自身的快照：答案页的「记错了 / 模糊 / 知道」以它为起点重算，
       * 只回退当前卡自身，不会覆盖答案页期间对其他卡、设置或 UI 的并发修改。
       */
      rewind: MemoryCardRewind;
    };

export interface MemoryFlow {
  run: MemoryRun;
  card: MemoryCard | null;
}

/** 首页：没在跑，屏上也没有卡。 */
export const IDLE_FLOW: MemoryFlow = { run: { kind: "idle" }, card: null };

// ── 读 ────────────────────────────────────────────────────────────────────

export function runKindOf(flow: MemoryFlow): MemoryRun["kind"] {
  return flow.run.kind;
}

/** 队列（首页恒为空）。 */
export function queueOf(flow: MemoryFlow): readonly string[] {
  return flow.run.kind === "idle" ? [] : flow.run.queue;
}

/** 复习记账（不在复习时为 `null`）。 */
export function reviewOf(flow: MemoryFlow): MemoryReviewRun | null {
  return flow.run.kind === "reviewing" ? flow.run.review : null;
}

/** 屏上那张卡的 id（没有卡时为 `null`）。 */
export function cardIdOf(flow: MemoryFlow): string | null {
  return flow.card?.id ?? null;
}

/** 屏上是不是「已经亮出答案」。 */
export function isAnswered(flow: MemoryFlow): boolean {
  return flow.card?.kind === "answered";
}

/** 答案页的自评结果（不在答案页时为 `null`）。 */
export function ratingOf(flow: MemoryFlow): MemoryAnswerKind | null {
  return flow.card?.kind === "answered" ? flow.card.rating : null;
}

/** 答案页的对错（不在答案页时为 `false`）。 */
export function correctnessOf(flow: MemoryFlow): boolean {
  return flow.card?.kind === "answered" ? flow.card.correct : false;
}

/** 答案页的判分前快照（不在答案页时为 `null`）。 */
export function rewindOf(flow: MemoryFlow): MemoryCardRewind | null {
  return flow.card?.kind === "answered" ? flow.card.rewind : null;
}

// ── 转移：会话进出 ────────────────────────────────────────────────────────

/** 开一轮学习（队列已排好序）。 */
export function startLearning(queue: readonly string[]): MemoryFlow {
  return {
    run: { kind: "learning", queue: [...queue] },
    card: null,
  };
}

/** 开一轮复习。 */
export function startReview(
  queue: readonly string[],
  review: MemoryReviewRun,
): MemoryFlow {
  return {
    run: {
      kind: "reviewing",
      queue: [...queue],
      review: cloneReview(review),
    },
    card: null,
  };
}

/** 回到首页：这一轮结束 / 退出（学习轮本身由调用方决定留不留）。 */
export function finishRun(): MemoryFlow {
  return IDLE_FLOW;
}

// ── 转移：屏上的卡 ────────────────────────────────────────────────────────

/** 出下一张卡（回到题干页）。首页调不动。 */
export function showCard(flow: MemoryFlow, id: string): MemoryFlow {
  if (flow.run.kind === "idle") return flow;
  return { run: flow.run, card: { kind: "asking", id } };
}

/** 自评：题干页 → 答案页。重复提交 / 首页都是空操作。 */
export function answerCard(
  flow: MemoryFlow,
  rating: MemoryAnswerKind,
  correct: boolean,
  rewind: Pick<MemoryCardRewind, "progress" | "poolItem">,
): MemoryFlow {
  if (flow.card?.kind !== "asking") return flow;
  const id = flow.card.id;
  const reviewRewind =
    flow.run.kind === "reviewing"
      ? captureCardReviewRewind(flow.run.review, id)
      : undefined;
  return {
    run: flow.run,
    card: {
      kind: "answered",
      id,
      rating,
      correct,
      rewind: {
        progress: rewind.progress ? { ...rewind.progress } : undefined,
        poolItem: rewind.poolItem ? { ...rewind.poolItem } : undefined,
        ...(reviewRewind ? { review: reviewRewind } : {}),
      },
    },
  };
}

/**
 * 答案页改判（「忘记」/「模糊」/「知道」）：答案页 → 答案页，换一档自评。
 *
 * 仅回退当前卡自身的复习记账快照到当前 `flow.run.review` 上，不覆盖并发修改的其他卡，
 * 所以反复改判不会叠加，也不会丢失答案页期间在总览/设置里的其他操作。
 * 题干页调不动（没判分就没有「改判」这回事）。
 */
export function reAnswer(
  flow: MemoryFlow,
  rating: MemoryAnswerKind,
  correct: boolean,
): MemoryFlow {
  if (flow.card?.kind !== "answered") return flow;
  const id = flow.card.id;
  const reviewRewind = flow.card.rewind.review;
  const run =
    flow.run.kind === "reviewing" && reviewRewind
      ? {
          ...flow.run,
          review: restoreCardReviewRewind(flow.run.review, id, reviewRewind),
        }
      : flow.run;
  return {
    run,
    card: {
      kind: "answered",
      id,
      rating,
      correct,
      rewind: flow.card.rewind,
    },
  };
}

// ── 转移：队列 ────────────────────────────────────────────────────────────

/** 整条队列换掉（开轮时按池子重建）。 */
export function replaceQueue(
  flow: MemoryFlow,
  ids: readonly string[],
): MemoryFlow {
  if (flow.run.kind === "idle") return flow;
  return { run: { ...flow.run, queue: [...ids] }, card: flow.card };
}

/** 队首挪到队尾（学习没连对够 / 复习没补完连对时用）。 */
export function rotateQueue(flow: MemoryFlow): MemoryFlow {
  if (flow.run.kind === "idle") return flow;
  const [head, ...rest] = flow.run.queue;
  if (head === undefined) return flow;
  return { run: { ...flow.run, queue: [...rest, head] }, card: flow.card };
}

/**
 * 记忆模式学习流的冷却轮数：
 * `min(poolSize - 1, max(3, floor(roundTarget * 0.3)))`。
 *
 * 优先级：硬上限 `poolSize - 1`（保证至少有 1 题可出）> 体验下限 3 > 比例值 30%。
 */
export function learningCooldown(
  poolSize: number,
  roundTarget: number,
): number {
  if (poolSize <= 1) return 0;
  const proportional = Math.max(3, Math.floor(roundTarget * 0.3));
  return Math.min(poolSize - 1, proportional);
}

/**
 * 从「由旧到新」排列的学习队列中按冷却期 + 二次方权重随机挑出下一题，并提到队首。
 *
 * 其余元素保持原有从旧到新的相对顺序，因此不需要额外的 `lastSelectedRound` 字段；
 * 队尾的 `cooldown` 道题被排除在候选之外（刚出现过的不会立刻重出）。
 */
export function pickNextLearningQueue(
  queue: readonly string[],
  roundTarget: number,
  random: () => number = Math.random,
): string[] {
  const n = queue.length;
  if (n <= 1) return [...queue];

  const cooldown = learningCooldown(n, roundTarget);
  const span = n - cooldown;
  const weights: WeightedPoolItem[] = [];

  for (let i = 0; i < n; i += 1) {
    const roundsSinceSelected = n - 1 - i;
    if (roundsSinceSelected < cooldown) continue;
    const t =
      span > 0 ? Math.min(1, (roundsSinceSelected - cooldown + 1) / span) : 1;
    weights.push({
      id: queue[i],
      roundsSinceSelected,
      weight: t * t,
    });
  }

  const pickedId = selectWeightedId(weights, random) ?? queue[0];
  if (pickedId === queue[0]) return [...queue];
  return [pickedId, ...queue.filter((id) => id !== pickedId)];
}

/** 出队（队首）。 */
export function dropQueueHead(flow: MemoryFlow): MemoryFlow {
  if (flow.run.kind === "idle") return flow;
  return {
    run: { ...flow.run, queue: flow.run.queue.slice(1) },
    card: flow.card,
  };
}

/** 从队列里剔掉某张卡（在总览里被标熟 / 已不在池子里）。 */
export function dropFromQueue(flow: MemoryFlow, id: string): MemoryFlow {
  if (flow.run.kind === "idle") return flow;
  const queue = flow.run.queue.filter((other) => other !== id);
  if (queue.length === flow.run.queue.length) return flow;
  return { run: { ...flow.run, queue }, card: flow.card };
}

/** 只留下池子里还有的卡（池子是轮的投影，队列跟着它收敛）。 */
export function retainInQueue(
  flow: MemoryFlow,
  keep: ReadonlySet<string>,
): MemoryFlow {
  if (flow.run.kind === "idle") return flow;
  const queue = flow.run.queue.filter((id) => keep.has(id));
  if (queue.length === flow.run.queue.length) return flow;
  return { run: { ...flow.run, queue }, card: flow.card };
}

/** 往队尾追加（补卡 / 本轮重新排）。 */
export function appendQueue(
  flow: MemoryFlow,
  ids: readonly string[],
): MemoryFlow {
  if (flow.run.kind === "idle" || ids.length === 0) return flow;
  return {
    run: { ...flow.run, queue: [...flow.run.queue, ...ids] },
    card: flow.card,
  };
}

// ── 转移：复习记账 ────────────────────────────────────────────────────────
//
// 这些只在 `run.kind === "reviewing"` 时生效；不在复习时调用它们是空操作
// （以前那批平行字段在任何时候都「存在」，于是写错地方也不报错）。

/** 改复习记账的某几项（`reviewed` / `failed` 会复制一份，避免共享引用）。 */
export function patchReview(
  flow: MemoryFlow,
  patch: Partial<MemoryReviewRun>,
): MemoryFlow {
  if (flow.run.kind !== "reviewing") return flow;
  return {
    run: { ...flow.run, review: { ...flow.run.review, ...patch } },
    card: flow.card,
  };
}

/** 这道卡本轮要连对几次。 */
export function setReviewTarget(
  flow: MemoryFlow,
  id: string,
  target: number,
): MemoryFlow {
  const review = reviewOf(flow);
  if (!review) return flow;
  return patchReview(flow, { target: { ...review.target, [id]: target } });
}

/** 这道卡的本轮要求已经补完了。 */
export function clearReviewTarget(flow: MemoryFlow, id: string): MemoryFlow {
  const review = reviewOf(flow);
  if (!review || review.target[id] === undefined) return flow;
  const target = { ...review.target };
  delete target[id];
  return patchReview(flow, { target });
}

/** 记一道「今天过关了」（进度条靠它变绿，幂等）。 */
export function addReviewed(flow: MemoryFlow, id: string): MemoryFlow {
  const review = reviewOf(flow);
  if (!review || review.reviewed.includes(id)) return flow;
  return patchReview(flow, { reviewed: [...review.reviewed, id] });
}

/** 从「今天已过关」里移除一道卡（在总览里被重学）。 */
export function removeReviewed(flow: MemoryFlow, id: string): MemoryFlow {
  const review = reviewOf(flow);
  if (!review || !review.reviewed.includes(id)) return flow;
  return patchReview(flow, {
    reviewed: review.reviewed.filter((other) => other !== id),
  });
}

/** 记一道「今天答过了」（含忘记 / 模糊；统计用，幂等）。 */
export function addTouched(flow: MemoryFlow, id: string): MemoryFlow {
  const review = reviewOf(flow);
  if (!review || review.touched.includes(id)) return flow;
  return patchReview(flow, { touched: [...review.touched, id] });
}

/** 从「今天答过」里移除一道卡（在总览里被重学）。 */
export function removeTouched(flow: MemoryFlow, id: string): MemoryFlow {
  const review = reviewOf(flow);
  if (!review || !review.touched.includes(id)) return flow;
  return patchReview(flow, {
    touched: review.touched.filter((other) => other !== id),
  });
}

/** 改这张卡本轮的连对次数。 */
export function setReviewStreak(
  flow: MemoryFlow,
  id: string,
  streak: number,
): MemoryFlow {
  const review = reviewOf(flow);
  if (!review) return flow;
  return patchReview(flow, {
    streaks: { ...review.streaks, [id]: Math.max(0, Math.floor(streak)) },
  });
}

/** 这张卡过关了：连对记账可以丢掉（它已经不在队列里）。 */
export function clearReviewStreak(flow: MemoryFlow, id: string): MemoryFlow {
  const review = reviewOf(flow);
  if (!review || review.streaks[id] === undefined) return flow;
  const streaks = { ...review.streaks };
  delete streaks[id];
  return patchReview(flow, { streaks });
}

/** 记一道「本轮降级过」（幂等）。 */
export function addFailed(flow: MemoryFlow, id: string): MemoryFlow {
  const review = reviewOf(flow);
  if (!review || review.failed.includes(id)) return flow;
  return patchReview(flow, { failed: [...review.failed, id] });
}

/** 记录某道卡在本轮已结算的最严重降级与入轮基准。 */
export function setReviewPenalty(
  flow: MemoryFlow,
  id: string,
  penalty: MemoryReviewPenalty,
): MemoryFlow {
  const review = reviewOf(flow);
  if (!review) return flow;
  return patchReview(flow, {
    penalties: {
      ...(review.penalties ?? {}),
      [id]: { kind: penalty.kind, base: { ...penalty.base } },
    },
  });
}

/** 某道卡不再是「本轮降级过」（在总览里被标熟）。 */
export function removeFailed(flow: MemoryFlow, id: string): MemoryFlow {
  const review = reviewOf(flow);
  if (!review) return flow;
  const hasFailed = review.failed.includes(id);
  const hasPenalty = review.penalties?.[id] !== undefined;
  if (!hasFailed && !hasPenalty) return flow;
  const nextPenalties = review.penalties ? { ...review.penalties } : undefined;
  if (nextPenalties) delete nextPenalties[id];
  return patchReview(flow, {
    failed: review.failed.filter((other) => other !== id),
    ...(nextPenalties ? { penalties: nextPenalties } : {}),
  });
}

function captureCardReviewRewind(
  review: MemoryReviewRun,
  id: string,
): MemoryCardReviewRewind {
  const penalty = review.penalties?.[id];
  return {
    target: review.target[id],
    streak: review.streaks[id],
    wasFailed: review.failed.includes(id),
    wasTouched: review.touched.includes(id),
    penalty: penalty
      ? { kind: penalty.kind, base: { ...penalty.base } }
      : undefined,
  };
}

function restoreCardReviewRewind(
  current: MemoryReviewRun,
  id: string,
  rewind: MemoryCardReviewRewind,
): MemoryReviewRun {
  const target = { ...current.target };
  if (rewind.target !== undefined) target[id] = rewind.target;
  else delete target[id];

  const streaks = { ...current.streaks };
  if (rewind.streak !== undefined) streaks[id] = rewind.streak;
  else delete streaks[id];

  const failed = rewind.wasFailed
    ? current.failed.includes(id)
      ? [...current.failed]
      : [...current.failed, id]
    : current.failed.filter((other) => other !== id);

  const touched = rewind.wasTouched
    ? current.touched.includes(id)
      ? [...current.touched]
      : [...current.touched, id]
    : current.touched.filter((other) => other !== id);

  const nextPenalties: Record<string, MemoryReviewPenalty> = current.penalties
    ? Object.fromEntries(
        Object.entries(current.penalties).map(([k, p]) => [
          k,
          { kind: p.kind, base: { ...p.base } },
        ]),
      )
    : {};
  if (rewind.penalty !== undefined) {
    nextPenalties[id] = {
      kind: rewind.penalty.kind,
      base: { ...rewind.penalty.base },
    };
  } else {
    delete nextPenalties[id];
  }

  return {
    target,
    reviewed: [...current.reviewed],
    touched,
    failed,
    streaks,
    ...(Object.keys(nextPenalties).length > 0
      ? { penalties: nextPenalties }
      : {}),
  };
}

function cloneReview(review: MemoryReviewRun): MemoryReviewRun {
  const penalties = review.penalties
    ? Object.fromEntries(
        Object.entries(review.penalties).map(([id, p]) => [
          id,
          { kind: p.kind, base: { ...p.base } },
        ]),
      )
    : undefined;
  return {
    target: { ...review.target },
    reviewed: [...review.reviewed],
    touched: [...review.touched],
    failed: [...review.failed],
    streaks: { ...review.streaks },
    ...(penalties ? { penalties } : {}),
  };
}
