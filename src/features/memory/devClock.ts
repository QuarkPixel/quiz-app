/**
 * 临时调试用：让记忆模式的时间「快进」若干天，方便检验复习曲线。
 *
 * 删除方式（三处，全部删完即与原始代码一致）：
 *   1. 删掉本文件
 *   2. `MemorySession.svelte.ts` 里删掉 `devClock` 的 import、`debugAddDay()` /
 *      `debugDayOffset` / `debugResetDays()`，并把 `debugOffset` 字段、`now`
 *      getter 里的 `devNow(this.debugOffset)` 换回 `Date.now()`（测试用的
 *      `fixedNow` 要保留）
 *   3. `MemorySettings.svelte` 里删掉「时间修改」那一段（含 devAddDay 的 import）
 */

import {
  MEMORY_DAY_START_HOUR,
  addDayKeys,
  dayAnchor,
  dayKeyOf,
} from "./day";

const STORAGE_KEY = "quiz_app_debug_day_offset";

/** 当前累积的快进天数（读完即忘，只用于 UI 显示） */
export function devDayOffset(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? Number(raw) || 0 : 0;
  } catch {
    return 0;
  }
}

/**
 * 在 `baseNow`（默认 `Date.now()`）的基础上按本地日历推进 `dayOffset` 天。
 *
 * 使用本地墙上时钟（`new Date(y, m, d + offsetDays, h, min, s, ms)`）平移，
 * 避免夏令时 23/25 小时切换日用原始毫秒偏移跨越凌晨 5 点换日线，
 * 保证 `dayKeyOf(devNow(k, now)) === addDayKeys(dayKeyOf(now), k)` 恒成立。
 */
export function devNow(dayOffset: number, baseNow = Date.now()): number {
  const offsetDays = Math.trunc(dayOffset);
  if (!Number.isFinite(offsetDays) || offsetDays === 0) return baseNow;
  const date = new Date(baseNow);
  if (Number.isNaN(date.getTime())) return baseNow;
  const shifted = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + offsetDays,
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
    date.getMilliseconds(),
  ).getTime();
  const expectedKey = addDayKeys(dayKeyOf(baseNow), offsetDays);
  if (dayKeyOf(shifted) === expectedKey) return shifted;
  // 极端时区若在 04:00→05:00 跳夏令时导致 04:xx 跨过换日线，回退到目标学习日 05:00
  const anchor = new Date(dayAnchor(expectedKey));
  anchor.setHours(MEMORY_DAY_START_HOUR, 0, 0, 0);
  return anchor.getTime();
}

/** 快进一天 */
export function devAddDay(): number {
  const next = devDayOffset() + 1;
  try {
    localStorage.setItem(STORAGE_KEY, String(next));
  } catch {
    // 存储不可用时忽略持久化错误
  }
  return next;
}

/** 清零 */
export function devResetDays(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 存储不可用时忽略持久化错误
  }
}
