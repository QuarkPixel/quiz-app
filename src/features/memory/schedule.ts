/**
 * 记忆模式统一排班接口（单一真相来源）。
 *
 * 存档里的 `MemoryProgress.nextDue` 只是每张卡自身的「锚定基准日」（供算法与同步层使用）；
 * 所有面向业务与 UI 的到期判定、今日队列、7 日预报、热力图圆点与列表状态文案，
 * 统一从 `createMemorySchedule(progress, now)` 获取，避免再次出现多处各算各的撕裂。
 */

import type { MemoryProgressMap, MemoryQuestion } from "@/types";
import { scheduleReviewOffsets } from "./algorithm";

export interface MemorySchedule {
  /** 单卡最终相对今天的偏移天数（`<= 0` 今日待复习，`>= 1` 未来第几天）；非复习态返回 `undefined`。 */
  offsetOf(id: string): number | undefined;
  /** 单卡今天是否需要复习（唯一判据）。 */
  isDueToday(id: string): boolean;
  /** 统计给定题目列表里今日待复习的题数。 */
  dueCount(questions: readonly MemoryQuestion[]): number;
  /** 计算未来各天（下标 `1..days-1`）的预计待复习题量；下标 `0` 留给调用方填今日汇总。 */
  futureBuckets(questions: readonly MemoryQuestion[], days: number): number[];
}

export function createMemorySchedule(
  progress: MemoryProgressMap | undefined,
  now: number,
  todayOccupiedSlots = 0,
): MemorySchedule {
  const offsets = scheduleReviewOffsets(progress, now, todayOccupiedSlots);

  const offsetOf = (id: string): number | undefined => offsets.get(id);
  const isDueToday = (id: string): boolean => {
    const offset = offsets.get(id);
    return offset !== undefined && offset <= 0;
  };

  return {
    offsetOf,
    isDueToday,
    dueCount(questions) {
      let count = 0;
      for (let i = 0; i < questions.length; i += 1) {
        if (isDueToday(questions[i].id)) count += 1;
      }
      return count;
    },
    futureBuckets(questions, days) {
      const buckets = new Array<number>(Math.max(1, Math.floor(days))).fill(0);
      for (let i = 0; i < questions.length; i += 1) {
        const offset = offsets.get(questions[i].id);
        if (offset === undefined || offset < 1 || offset >= buckets.length) continue;
        buckets[offset] += 1;
      }
      return buckets;
    },
  };
}
