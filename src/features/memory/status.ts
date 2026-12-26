/**
 * 卡片状态的单一真相来源。
 *
 * 记忆模式里「这道卡现在是什么状态」被多处消费（总览筛选、排序、列表状态、
 * 热力图、顶部统计卡片），统一收敛到此处的纯投影函数，避免各处维护平行 if 链。
 *
 * 四态语义：
 *   - `mastered`（已掌握）：`progress[id].state === "mastered"`
 *   - `reviewing`（复习中）：`progress[id].state === "reviewing"`
 *   - `learning`（学习中）：`progress[id].state === "learning"`，或已进入当前学习轮且尚未学会
 *   - `unlearned`（未学习）：其余未进入学习的卡片
 */

import type {
  MemoryProgress,
  MemoryProgressMap,
  MemoryRoundState,
} from "@/types";
import { memoryRoundRemaining } from "./round";

export type MemoryLearningStatus =
  | "unlearned"
  | "learning"
  | "reviewing"
  | "mastered";

/** 当前学习轮中尚未学会的卡片 id 集合（无进行中的学习轮时为空集）。 */
export function activeRoundLearningIdsOf(
  round: MemoryRoundState | null,
  progress: MemoryProgressMap,
): ReadonlySet<string> {
  if (!round) return new Set();
  const ids = new Set<string>();
  for (const id of memoryRoundRemaining(round)) {
    const state = progress[id]?.state;
    if (state === undefined || state === "learning") {
      ids.add(id);
    }
  }
  return ids;
}

/** 一道卡片的有效状态归类（完整四态）。 */
export function memoryLearningStatusOf(
  item: MemoryProgress | undefined,
  inActiveRound = false,
): MemoryLearningStatus {
  if (item) return item.state;
  return inActiveRound ? "learning" : "unlearned";
}

/** 未学习 / 学习中 / 已掌握；复习中返回「复习中」（调用方通常要换成更具体的说法）。 */
export function memoryStatusLabel(
  item: MemoryProgress | undefined,
  inActiveRound = false,
): string {
  switch (memoryLearningStatusOf(item, inActiveRound)) {
    case "unlearned":
      return "未学习";
    case "learning":
      return "学习中";
    case "reviewing":
      return "复习中";
    case "mastered":
      return "已掌握";
  }
}
