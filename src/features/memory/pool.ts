/**
 * 记忆模式活动池的纯投影（不碰 Svelte、不碰存储）。
 *
 * 展示顺序（自上而下）：
 *   1. 分割线上方（`mastered`）：本轮已掌握 / 今日已完成复习，按掌握先后排列
 *      （先掌握在上，后掌握在下，紧贴分割线上方）；
 *   2. 分割线；
 *   3. 分割线下方（`learning`）：本轮仍在学习 / 待复习的卡片（剔除当前屏上题目），
 *      越新出现且未掌握的越靠上（刚点「下一题」未掌握的卡片紧贴分割线下方）。
 */

import type {
  MemoryProgressMap,
  MemoryQuestion,
  MemoryRoundState,
} from "@/types";
import type { MemoryRun } from "./flow";

export interface MemoryPoolEntry {
  id: string;
  question: MemoryQuestion;
  /** 本轮是否已掌握（学习流：已学会毕业；复习流：本轮复习完成） */
  mastered: boolean;
  /** 本轮/历史是否已出现过（学习流：处于 learning；复习流：今日 touched） */
  seen: boolean;
  /** 轮内当前连对次数 */
  streak: number;
  /** 轮内目标连对次数 */
  requiredStreak: number;
}

export interface MemoryPoolSnapshot {
  /** 分割线上方：本轮已掌握（先掌握在上，后掌握在下） */
  mastered: MemoryPoolEntry[];
  /** 分割线下方：学习中 / 待复习（越新越上，不含当前题） */
  learning: MemoryPoolEntry[];
}

export interface MemoryPoolInput {
  run: MemoryRun;
  currentId: string | null;
  round: MemoryRoundState | null;
  progress: MemoryProgressMap;
  questionsById: ReadonlyMap<string, MemoryQuestion>;
  streakToLearn: number;
  /** 仅在点「下一题」未掌握回队时递增写入的顺序戳，用于把刚放回的卡片置顶到分割线下方。 */
  requeueOrder: Readonly<Record<string, number>>;
}

const EMPTY_SNAPSHOT: MemoryPoolSnapshot = { mastered: [], learning: [] };

/**
 * 排列分割线下方的未掌握条目：
 *   1. 本次会话刚点「下一题」放回的（按 `requeueOrder` 降序，越新越上）
 *   2. 其余已出现过的（如刷新续学后按队列逆序，越新越上）
 *   3. 尚未出现过的新卡（保持队列原序，落在最下方）
 */
function orderLearningIds(
  queue: readonly string[],
  exclude: ReadonlySet<string>,
  requeueOrder: Readonly<Record<string, number>>,
  isSeen: (id: string) => boolean,
): string[] {
  const requeued: { id: string; seq: number }[] = [];
  const seenFallback: string[] = [];
  const unseen: string[] = [];

  for (let i = 0; i < queue.length; i += 1) {
    const id = queue[i];
    if (exclude.has(id)) continue;
    const seq = requeueOrder[id];
    if (seq !== undefined) {
      requeued.push({ id, seq });
    } else if (isSeen(id)) {
      seenFallback.push(id);
    } else {
      unseen.push(id);
    }
  }

  requeued.sort((a, b) => b.seq - a.seq);
  seenFallback.reverse();

  return [
    ...requeued.map((item) => item.id),
    ...seenFallback,
    ...unseen,
  ];
}

export function buildMemoryPoolSnapshot(
  input: MemoryPoolInput,
): MemoryPoolSnapshot {
  const {
    run,
    currentId,
    round,
    progress,
    questionsById,
    streakToLearn,
    requeueOrder,
  } = input;

  if (run.kind === "idle") return EMPTY_SNAPSHOT;

  const normalizedStreak = Math.max(1, streakToLearn);

  if (run.kind === "learning") {
    const masteredIds = round?.masteredIds ?? [];
    const masteredSet = new Set(masteredIds);
    const mastered: MemoryPoolEntry[] = [];

    for (const id of masteredIds) {
      if (id === currentId) continue;
      const question = questionsById.get(id);
      if (!question) continue;
      mastered.push({
        id,
        question,
        mastered: true,
        seen: true,
        streak: normalizedStreak,
        requiredStreak: normalizedStreak,
      });
    }

    const exclude = new Set(masteredSet);
    if (currentId !== null) exclude.add(currentId);

    const orderedIds = orderLearningIds(
      run.queue,
      exclude,
      requeueOrder,
      (id) => progress[id]?.state === "learning",
    );

    const learning: MemoryPoolEntry[] = [];
    for (const id of orderedIds) {
      const question = questionsById.get(id);
      if (!question) continue;
      const item = progress[id];
      const seen = item?.state === "learning";
      learning.push({
        id,
        question,
        mastered: false,
        seen,
        streak: seen ? Math.max(0, item.streak) : 0,
        requiredStreak: normalizedStreak,
      });
    }

    return { mastered, learning };
  }

  // run.kind === "reviewing"
  const review = run.review;
  const masteredSet = new Set(review.reviewed);
  const mastered: MemoryPoolEntry[] = [];

  for (const id of review.reviewed) {
    if (id === currentId) continue;
    const question = questionsById.get(id);
    if (!question) continue;
    mastered.push({
      id,
      question,
      mastered: true,
      seen: true,
      streak: 1,
      requiredStreak: 1,
    });
  }

  const exclude = new Set(masteredSet);
  if (currentId !== null) exclude.add(currentId);

  const touchedSet = new Set(review.touched);
  const orderedIds = orderLearningIds(
    run.queue,
    exclude,
    requeueOrder,
    (id) => touchedSet.has(id),
  );

  const learning: MemoryPoolEntry[] = [];
  for (const id of orderedIds) {
    const question = questionsById.get(id);
    if (!question) continue;
    const requiredStreak = Math.max(1, review.target[id] ?? 1);
    const streak = Math.max(0, review.streaks[id] ?? 0);
    learning.push({
      id,
      question,
      mastered: false,
      seen: touchedSet.has(id),
      streak,
      requiredStreak,
    });
  }

  return { mastered, learning };
}
