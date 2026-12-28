// @vitest-environment node
/**
 * 显式时区回归测试。
 *
 * Node 的 `worker_threads`（Vitest `pool: "vmThreads"`）不支持在进程内动态修改
 * `process.env.TZ`（修改不会影响已启动 worker 的 V8/ICU 时区），因此本项目在
 * `vite.config.ts` 的 `test.projects` 中使用 `pool: "forks"` + `env: { TZ }`，
 * 每次 `pnpm test` 都会自动在 `tz:UTC`、`tz:Asia/Shanghai`、
 * `tz:America/Los_Angeles`、`tz:Pacific/Auckland` 四个显式时区下复用执行。
 *
 * 本文件在 `describe` 标题中显式打印当前运行时的 IANA 时区 `[TZ=...]`。
 */

import { describe, expect, test } from "vitest";

import { isDueOnDay, startOfDay, studyDay } from "@/features/memory/algorithm";
import { addDayKeys, dayKeyOf, dueAnchor } from "@/features/memory/day";
import { devNow } from "@/features/memory/devClock";
import { finishRun } from "@/features/memory/flow";
import { reviewQueueTodayOf } from "@/features/memory/sessionQueries";
import { createDefaultMemorySettings } from "@/features/memory/settings";
import { createEmptyStoredState } from "@/store";
import type { MemoryProgress, MemoryQuestion, RuntimeState } from "@/types";

const ACTIVE_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

const SAMPLE_QUESTIONS: MemoryQuestion[] = [
  { id: "q1", type: "memory", question: "题干 1", answer: "答案 1" },
];

function makeReviewProgress(dueAt: number): MemoryProgress {
  return {
    state: "reviewing",
    level: 1,
    streak: 0,
    lapses: 0,
    lastReview: dueAt,
    nextDue: dueAt,
  };
}

function makeQueryInput(progress: Record<string, MemoryProgress>, now: number) {
  const appState: RuntimeState = {
    ...createEmptyStoredState(),
    masteredMistakes: {},
    pendingIds: [],
    memory: {
      progress,
      settings: createDefaultMemorySettings(),
    },
  };
  return {
    appState,
    flow: finishRun(),
    questions: SAMPLE_QUESTIONS,
    now,
    round: null,
    savedSessions: undefined,
  };
}

describe(`[TZ=${ACTIVE_TZ}] 凌晨 5 点换日、dueAnchor 与 DST 边界`, () => {
  test("显式运行时时区已声明（非未定义）", () => {
    expect(ACTIVE_TZ).toBeTruthy();
    if (process.env.TZ) {
      expect(ACTIVE_TZ).toBe(process.env.TZ);
    }
  });

  test("本地凌晨 04:59 归属前一天，05:00 归属当天", () => {
    const beforeRollover = new Date(2026, 9, 10, 4, 59, 59).getTime();
    const atRollover = new Date(2026, 9, 10, 5, 0, 0).getTime();

    expect(dayKeyOf(beforeRollover)).toBe(20261009);
    expect(dayKeyOf(atRollover)).toBe(20261010);
  });

  test("dueAnchor(20261010) 在当前时区落回 2026-10-10 当天", () => {
    const anchor = dueAnchor(20261010);
    const noonLocal = new Date(2026, 9, 10, 12, 0, 0).getTime();
    const today = studyDay(noonLocal);

    expect(startOfDay(anchor)).toBe(today);
    expect(isDueOnDay(makeReviewProgress(anchor), today)).toBe(true);
  });

  test("reviewQueueTodayOf 对昨日 dueAnchor 卡判定到期，对明日卡判定未到期", () => {
    const now = new Date(2026, 9, 10, 12, 0, 0).getTime();
    const todayKey = dayKeyOf(now);
    const yesterdayDue = dueAnchor(addDayKeys(todayKey, -1));
    const tomorrowDue = dueAnchor(addDayKeys(todayKey, 1));

    const dueQueue = reviewQueueTodayOf(
      makeQueryInput({ q1: makeReviewProgress(yesterdayDue) }, now),
    );
    expect(dueQueue.map((q) => q.id)).toEqual(["q1"]);

    const futureQueue = reviewQueueTodayOf(
      makeQueryInput({ q1: makeReviewProgress(tomorrowDue) }, now),
    );
    expect(futureQueue).toEqual([]);
  });

  test("同一绝对时刻 2026-10-10T04:00:00Z 按当前时区正确映射学习日", () => {
    const instant = Date.UTC(2026, 9, 10, 4, 0, 0);
    const expectedByTz: Record<string, number> = {
      UTC: 20261009, // UTC 04:00，未过 05:00 换日线
      "Asia/Shanghai": 20261010, // UTC+8 12:00
      "America/Los_Angeles": 20261009, // PDT(UTC-7) 2026-10-09 21:00
      "Pacific/Auckland": 20261010, // NZDT(UTC+13) 2026-10-10 17:00
    };

    const expected = expectedByTz[ACTIVE_TZ];
    if (expected !== undefined) {
      expect(dayKeyOf(instant)).toBe(expected);
    } else {
      // 其他未列举时区仍应满足与本地 getHours() 一致的换日规则
      const d = new Date(instant);
      const localDay =
        d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
      expect(dayKeyOf(instant)).toBe(
        d.getHours() < 5 ? addDayKeys(localDay, -1) : localDay,
      );
    }
  });

  test("DST 夏令时切换日（2026-03-08 与 2026-11-01）devNow 偏移不丢天", () => {
    const springBefore = new Date(2026, 2, 7, 12, 0, 0).getTime();
    expect(dayKeyOf(devNow(1, springBefore))).toBe(20260308);
    expect(dayKeyOf(devNow(2, springBefore))).toBe(20260309);

    const fallBefore = new Date(2026, 9, 31, 12, 0, 0).getTime();
    expect(dayKeyOf(devNow(1, fallBefore))).toBe(20261101);
    expect(dayKeyOf(devNow(2, fallBefore))).toBe(20261102);
  });
});
