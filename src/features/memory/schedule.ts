/**
 * 记忆模式统一排班接口（单一真相来源）。
 *
 * 存档里的 `MemoryProgress.nextDue` 只是每张卡自身的「锚定基准日」（供算法与同步层使用）；
 * 所有面向业务与 UI 的到期判定、今日队列、7 日预报、热力图圆点与列表状态文案，
 * 统一从 `createMemorySchedule(progress, now)` 获取，避免再次出现多处各算各的撕裂。
 */

import type {
  MemoryBankSettings,
  MemoryProgressMap,
  MemoryQuestion,
} from "@/types";
import {
  advanceReview,
  diffDays,
  graduateDaysForSettings,
  scheduleReviewOffsets,
  studyDay,
} from "./algorithm";
import { addDayKeys, dayAnchor, dayKeyOf } from "./day";

const NOON_OFFSET_MS = 12 * 60 * 60 * 1000;
/** 顺延推算的远期裁剪缓冲天数（单卡负载均衡最大半径为 5 天，留 3 倍余量吸收相邻波峰传导）。 */
const FORECAST_HORIZON_BUFFER_DAYS = 15;

export interface MemorySchedule {
  /** 单卡最终相对今天的偏移天数（`<= 0` 今日待复习，`>= 1` 未来第几天）；非复习态返回 `undefined`。 */
  offsetOf(id: string): number | undefined;
  /** 单卡今天是否需要复习（唯一判据）。 */
  isDueToday(id: string): boolean;
  /** 统计给定题目列表里今日待复习的题数。 */
  dueCount(questions: readonly MemoryQuestion[]): number;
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
  };
}

/**
 * 逐日推算未来各天（下标 `1..days-1`）的预计待复习题量；下标 `0` 留给调用方填今日汇总。
 *
 * 假设每日将当日待复习卡片全部标为「知道」，沿 FSRS-5 与全局负载均衡逐日推进：
 * 例如明天待复习且标为「知道」后间隔 4 天的卡片，也会计入第 5 天的预计待复习量；
 * 达到毕业稳定性的卡片自动退出后续计数。
 */
export function projectFutureReviewBuckets(
  progress: MemoryProgressMap | undefined,
  questions: readonly MemoryQuestion[],
  now: number,
  days: number,
  settings: Pick<MemoryBankSettings, "graduateReviews" | "targetRetention">,
  todaySchedule: MemorySchedule,
): number[] {
  const count = Math.max(1, Math.floor(days));
  const buckets = new Array<number>(count).fill(0);
  if (!progress || count <= 1 || questions.length === 0) return buckets;

  const today = studyDay(now);
  const horizonDays = count + FORECAST_HORIZON_BUFFER_DAYS;

  const simProgress: MemoryProgressMap = {};
  let hasReviewing = false;
  for (const id in progress) {
    const item = progress[id];
    if (
      item &&
      item.state === "reviewing" &&
      item.nextDue > 0 &&
      diffDays(today, item.nextDue) <= horizonDays
    ) {
      simProgress[id] = item;
      hasReviewing = true;
    }
  }
  if (!hasReviewing) return buckets;

  const retention = settings.targetRetention;
  const graduateDays = graduateDaysForSettings(
    settings.graduateReviews,
    retention,
  );

  // 第 0 天（今天）：将今日尚未完成（仍到期）的卡片按「知道」结算，供后续各天顺延推算
  for (const id in simProgress) {
    if (!todaySchedule.isDueToday(id)) continue;
    const next = advanceReview(simProgress[id], graduateDays, now, retention);
    if (
      next.state === "reviewing" &&
      diffDays(today, next.nextDue) <= horizonDays
    ) {
      simProgress[id] = next;
    } else {
      delete simProgress[id];
    }
  }

  const todayKey = dayKeyOf(now);
  for (let offset = 1; offset < count; offset += 1) {
    const simNow = dayAnchor(addDayKeys(todayKey, offset)) + NOON_OFFSET_MS;
    const offsets = scheduleReviewOffsets(simProgress, simNow, 0);
    if (offsets.size === 0) break;

    let dayCount = 0;
    for (let i = 0; i < questions.length; i += 1) {
      const cardOffset = offsets.get(questions[i].id);
      if (cardOffset !== undefined && cardOffset <= 0) {
        dayCount += 1;
      }
    }
    buckets[offset] = dayCount;

    if (offset + 1 < count) {
      for (const [id, cardOffset] of offsets) {
        if (cardOffset > 0) continue;
        const item = simProgress[id];
        if (!item) continue;
        const next = advanceReview(item, graduateDays, simNow, retention);
        if (
          next.state === "reviewing" &&
          diffDays(today, next.nextDue) <= horizonDays
        ) {
          simProgress[id] = next;
        } else {
          delete simProgress[id];
        }
      }
    }
  }

  return buckets;
}
