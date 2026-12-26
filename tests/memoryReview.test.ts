// @vitest-environment node
import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "vitest";
import { flushSync } from "svelte";

import {
  addDays,
  advanceReview,
  createReviewProgress,
  diffDays,
  effectiveStability,
  resetReview,
  studyDay,
} from "@/features/memory/algorithm";
import { createDefaultMemorySettings } from "@/features/memory/settings";

import { dayKeyOf, addDayKeys } from "@/features/memory/day";
import { createReviewSession } from "@/features/memory/session";
import { MEMORY_ANSWER_CODE } from "@/quiz/types/memory/logic";
import { loadStoredState, saveState } from "@/store";

import type { MemoryProgressMap } from "@/types";
import {
  BASE_TIME,
  answer,
  answerKind,
  emptyState,
  makeSession,
} from "./helpers/memorySessionHelper";

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
});

describe("记忆模式：复习流", () => {
  it("答对一次即过：推进间隔", () => {    const hash = "memory_review_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: { a: createReviewProgress(BASE_TIME, 1) },
        settings: createDefaultMemorySettings(),
      },
    });

    // 「今天」= 次日 06:00（一天从凌晨 5 点开始算，所以 00:01 还算前一天）
    const now = addDays(studyDay(BASE_TIME), 1) + 6 * 60 * 60_000;
    const session = makeSession(["a"], { hash, now });
    expect(session.dueCount).toBe(1);

    session.startReview();
    expect(session.run).toBe("reviewing");
    answer(session, true);

    expect(session.progress.a.level).toBe(2);
    // 首夜 1 天答对后，FSRS-5 90% 留存率推进到约 4 天后
    expect(
      diffDays(addDays(studyDay(BASE_TIME), 1), session.progress.a.nextDue),
    ).toBeGreaterThanOrEqual(3);
  });

  it("复习答错：阶梯归零、本轮要连对 N 次才算复习完", () => {
    const hash = "memory_fail_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {
          a: {
            ...createReviewProgress(BASE_TIME, 1),
            level: 4,
            lapses: 0,
          },
        },
        settings: createDefaultMemorySettings(),
      },
    });

    // 「今天」= 次日 06:00（一天从凌晨 5 点开始算，所以 00:01 还算前一天）
    const now = addDays(studyDay(BASE_TIME), 1) + 6 * 60 * 60_000;
    const session = makeSession(["a"], { hash, now });
    session.startReview();
    expect(session.progress.a.level).toBe(4);

    // 答错：掌握阶梯归零（明天从 1 天重来），本轮目标变成 N=3
    answer(session, false);
    expect(session.progress.a.level).toBe(1);
    expect(session.progress.a.lapses).toBe(1);
    expect(session.progress.a.nextDue).toBe(
      addDays(studyDay(BASE_TIME), 2),
    );
    expect(session.run).toBe("reviewing");
    expect(session.requiredStreak).toBe(3);

    // 连对 2 次还没完成，卡片继续出现（轮内连对存在会话里，不写进长期进度）
    answer(session, true);
    expect(session.reviewStreak).toBe(1);
    expect(session.progress.a.streak).toBe(0);
    expect(session.run).toBe("reviewing");
    answer(session, true);
    expect(session.reviewStreak).toBe(2);
    expect(session.run).toBe("reviewing");

    // 第 3 次连对 = 本轮复习完成；但本轮失败过，所以**不推进掌握阶梯**：
    // 阶梯停在第 1 级，下次复习仍然是「明天」（BASE_TIME + 2 天）
    answer(session, true);
    expect(session.run).toBe("idle");
    expect(session.progress.a.level).toBe(1);
    expect(session.progress.a.nextDue).toBe(
      addDays(studyDay(BASE_TIME), 2),
    );
  });

  it("复习答错：第二天就到期（不是两天），阶梯停在第 1 级", () => {
    const hash = "memory_fail_interval_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: { a: createReviewProgress(BASE_TIME) }, // level 1，今天（BASE+1）到期
        settings: createDefaultMemorySettings(),
      },
    });

    // 「今天」= 次日 06:00（一天从凌晨 5 点开始算，所以 00:01 还算前一天）
    const now = addDays(studyDay(BASE_TIME), 1) + 6 * 60 * 60_000;
    const session = makeSession(["a"], { hash, now });
    session.startReview();

    // 答错：阶梯归零 + 明天到期
    session.selectedAnswers = [0];
    session.submit();
    flushSync();
    expect(session.progress.a.level).toBe(1);
    expect(session.progress.a.nextDue).toBe(
      addDays(studyDay(BASE_TIME), 2),
    );

    // 本轮再连对 3 次「复习完成」——但本轮失败过，阶梯不许被推进
    session.advanceQuestionFlow();
    flushSync();
    for (let i = 0; i < 3; i++) answer(session, true);

    expect(session.run).toBe("idle");
    expect(session.progress.a.level).toBe(1);
    expect(session.progress.a.streak).toBe(0);
    // 关键断言：下次复习是「明天」（BASE+2），而不是被推成 BASE+3
    expect(session.progress.a.nextDue).toBe(
      addDays(studyDay(BASE_TIME), 2),
    );
  });

  it("复习答错后连对完成本轮：进度条把这道算成已复习", () => {
    const hash = "memory_fail_progress_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {
          a: createReviewProgress(BASE_TIME, 1),
          b: createReviewProgress(BASE_TIME, 1),
        },
        settings: createDefaultMemorySettings(),
      },
    });

    // 「今天」= 次日 06:00（一天从凌晨 5 点开始算，所以 00:01 还算前一天）
    const now = addDays(studyDay(BASE_TIME), 1) + 6 * 60 * 60_000;
    const session = makeSession(["a", "b"], { hash, now });
    session.startReview();
    expect(session.reviewTotal).toBe(2);

    // 第一道答错 → **不算过关**：进度条分子不动，它留在队列里等连对
    session.selectedAnswers = [0];
    session.submit();
    flushSync();
    const failedId = session.currentQuestion!.id;
    expect(session.reviewDoneCount).toBe(0);
    // 但「今天碰过」记下来了（统计口径）
    expect(session.touchedCount).toBe(1);
    session.advanceQuestionFlow();
    flushSync();
    // 答错的卡在本轮还会再出现，直到连对 N 次
    while (session.run === "reviewing" && session.currentQuestion) {
      answer(session, true);
    }
    // 连对补完之后才真正算「过关」
    expect(session.reviewDoneCount).toBe(2);
    expect(session.progress[failedId].nextDue).toBe(
      addDays(studyDay(BASE_TIME), 2),
    );
  });

  it("复习中途再答错：连对清零，重新需要连对 N 次", () => {
    const hash = "memory_fail_again_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: { a: createReviewProgress(BASE_TIME, 1) },
        settings: createDefaultMemorySettings(),
      },
    });
    // 「今天」= 次日 06:00（一天从凌晨 5 点开始算，所以 00:01 还算前一天）
    const now = addDays(studyDay(BASE_TIME), 1) + 6 * 60 * 60_000;
    const session = makeSession(["a"], { hash, now });
    session.startReview();

    answer(session, false);
    answer(session, true);
    answer(session, true);
    expect(session.reviewStreak).toBe(2);

    // 第 3 次答错 → 连对清零，重新从 0 开始数
    answer(session, false);
    expect(session.reviewStreak).toBe(0);
    expect(session.progress.a.level).toBe(1);

    for (let i = 0; i < 3; i++) {
      expect(session.run).toBe("reviewing");
      answer(session, true);
    }
    expect(session.run).toBe("idle");
    // 本轮失败过 → 阶梯停在第 1 级（明天重来），不再往上推
    expect(session.progress.a.level).toBe(1);
    expect(session.progress.a.nextDue).toBe(
      addDays(studyDay(BASE_TIME), 2),
    );
  });

  it("到期题全部进入本轮，顺序随机（不再按逾期排序）", () => {
    const hash = "memory_order_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {
          a: { ...createReviewProgress(BASE_TIME), level: 2, nextDue: addDays(BASE_TIME, -1) },
          b: { ...createReviewProgress(BASE_TIME), level: 2, nextDue: addDays(BASE_TIME, -9) },
          c: { ...createReviewProgress(BASE_TIME), level: 2, nextDue: addDays(BASE_TIME, -4) },
        },
        settings: createDefaultMemorySettings(),
      },
    });

    const session = makeSession(["a", "b", "c"], { hash, now: BASE_TIME });
    session.startReview();

    const seen: string[] = [];
    while (session.run === "reviewing" && session.currentQuestion) {
      seen.push(session.currentQuestion.id);
      answer(session, true);
    }
    // 三道都复习到了，顺序不做断言（本轮内部随机）
    expect([...seen].sort()).toEqual(["a", "b", "c"]);
  });

  it("没有到期的题时不进入答题流", () => {
    const session = makeSession(["a"]);
    session.startReview();
    expect(session.run).toBe("idle");
  });
});

// ---------------------------------------------------------------------------
// 5. 持久化
// ---------------------------------------------------------------------------

describe("记忆模式：答错后的「重新连对」跨会话", () => {
  /** 「今天」= BASE_TIME 的次日 06:00（一天从凌晨 5 点开始算） */
  const dayAfterBase = addDays(studyDay(BASE_TIME), 1) + 6 * 60 * 60_000;

  function saveDueCard(hash: string, ids: string[]): void {
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: Object.fromEntries(
          ids.map((id) => [id, createReviewProgress(BASE_TIME, 1)]),
        ),
        settings: createDefaultMemorySettings(),
      },
    });
  }

  it("答错后退出再进来：这道卡仍在本轮，必须补完连对 N 次", () => {
    const hash = "memory_retry_resume_hash";
    saveDueCard(hash, ["a"]);

    const session = makeSession(["a"], { hash, now: dayAfterBase });
    session.startReview();
    answer(session, false);

    // 待办同时落盘：这一步退出后不会丢
    expect(session.progress.a.level).toBe(1);
    expect(session.progress.a.nextDue).toBe(
      addDays(studyDay(BASE_TIME), 2),
    );
    const stored = loadStoredState(hash);
    expect(stored.memory?.sessions?.review?.day).toBe(dayKeyOf(dayAfterBase));
    expect(stored.memory?.sessions?.review?.targets.a).toBe(3);

    answer(session, true);
    expect(session.reviewStreak).toBe(1);
    session.exitSession();

    // 重新进来：卡片已经不在「到期」里，但今天还没补完
    const resumed = makeSession(["a"], { hash, now: dayAfterBase });
    expect(resumed.dueCount).toBe(0);
    expect(resumed.pendingRetryCount).toBe(1);
    expect(resumed.reviewableCount).toBe(1);

    resumed.startReview();
    expect(resumed.run).toBe("reviewing");
    expect(resumed.reviewTotal).toBe(1);
    expect(resumed.requiredStreak).toBe(3);

    // 轮内连对**跨会话保留**：上次已经答对 1 次，接着从 1 数（这正是
    // 「换设备 / 刷新后接着数」的那条要求）
    expect(resumed.reviewStreak).toBe(1);
    answer(resumed, true);
    expect(resumed.reviewStreak).toBe(2);
    expect(resumed.run).toBe("reviewing");

    // 第 3 次连对 = 本轮复习完成
    answer(resumed, true);
    expect(resumed.run).toBe("idle");

    // 本轮失败过 → 阶梯不推进，仍是明天 1 天后再来
    expect(resumed.progress.a.level).toBe(1);
    expect(resumed.progress.a.nextDue).toBe(
      addDays(studyDay(BASE_TIME), 2),
    );
    // 待办清空，明天不会再被拉回本轮
    expect(
      loadStoredState(hash).memory?.sessions?.review?.targets,
    ).toEqual({});
  });

  it("跨到下一个学习日后作废：卡片按「到期」处理，答对一次即过", () => {
    const hash = "memory_retry_expired_hash";
    saveDueCard(hash, ["a"]);

    const first = makeSession(["a"], { hash, now: dayAfterBase });
    first.startReview();
    answer(first, false);
    expect(
      loadStoredState(hash).memory?.sessions?.review?.targets.a,
    ).toBe(3);
    first.exitSession();

    // 第二天：卡片今天到期，昨天的「连对 3 次」要求已经作废
    const nextDay = addDays(studyDay(BASE_TIME), 2) + 6 * 60 * 60_000;
    const second = makeSession(["a"], { hash, now: nextDay });
    expect(second.dueCount).toBe(1);
    expect(second.pendingRetryCount).toBe(0);

    second.startReview();
    expect(second.requiredStreak).toBe(1);
    answer(second, true);
    expect(second.run).toBe("idle");
    // 本轮没失败过 → 正常推进一级
    expect(second.progress.a.level).toBe(2);
  });

  it("答错后重新进来又答错：连对重新从 0 数，待办覆盖为 N", () => {
    const hash = "memory_retry_again_hash";
    saveDueCard(hash, ["a"]);

    const session = makeSession(["a"], { hash, now: dayAfterBase });
    session.startReview();
    answer(session, false);
    session.exitSession();

    const resumed = makeSession(["a"], { hash, now: dayAfterBase });
    resumed.startReview();
    answer(resumed, true);
    expect(resumed.reviewStreak).toBe(1);

    answer(resumed, false);
    expect(resumed.reviewStreak).toBe(0);
    expect(resumed.requiredStreak).toBe(3);
    expect(
      loadStoredState(hash).memory?.sessions?.review?.targets.a,
    ).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// 复习进度条跨会话：中途退出 / 刷新后接着数（曾经重进来变成 0 / N）
// ---------------------------------------------------------------------------

describe("记忆模式：复习进度条的跨会话续做", () => {
  /** 「今天」= BASE_TIME 的次日 06:00（一天从凌晨 5 点开始算） */
  const dayAfterBase = addDays(studyDay(BASE_TIME), 1) + 6 * 60 * 60_000;
  /** 再下一天 */
  const twoDaysAfterBase = addDays(studyDay(BASE_TIME), 2) + 6 * 60 * 60_000;

  const ids = "abcdefghij".split("");

  function seedDue(hash: string, count: number): void {
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: Object.fromEntries(
          ids
            .slice(0, count)
            .map((id) => [id, createReviewProgress(BASE_TIME, 1)]),
        ),
        settings: createDefaultMemorySettings(),
      },
    });
  }

  it("10 道到期，复习 5 道后退出再进来：进度条仍是 5 / 10，到期的照常能接着复习", () => {
    const hash = "memory_review_bar_resume_hash";
    seedDue(hash, 10);

    const session = makeSession(ids.slice(0, 10), { hash, now: dayAfterBase });
    session.startReview();
    expect(session.reviewTotal).toBe(10);

    for (let i = 0; i < 5; i++) answer(session, true);
    expect(session.reviewDoneCount).toBe(5);
    const doneSoFar = [...session.reviewedIds];

    // 中途退出（「退出本轮」）
    session.exitSession();
    expect(session.reviewDoneCount).toBe(5);

    // 重新进来（= 刷新页面后重开这个题库）：盘上带着今天的复习进度
    const resumed = makeSession(ids.slice(0, 10), { hash, now: dayAfterBase });
    // 首页说的数字与复习入口必须一致（同一份判据 `reviewQueueToday`）：
    // 刚过的那 5 道已经推到未来了，所以现在只剩 5 道到期
    expect(resumed.dueCount).toBe(5);
    expect(resumed.reviewableCount).toBe(5);
    resumed.startReview();
    expect(resumed.run).toBe("reviewing");
    expect(resumed.reviewDoneCount).toBe(5);
    // 分母接着开轮时定下的 10，不会因为队列只剩 5 道就缩成 5 / 5
    expect(resumed.reviewTotal).toBe(10);
    expect(resumed.reviewedIds).toEqual(doneSoFar);
    expect(resumed.appState.activePool).toHaveLength(5);

    // 接着做完：进度条走满 10 / 10
    let guard = 0;
    while (resumed.run === "reviewing" && resumed.currentQuestion) {
      expect(guard++).toBeLessThan(30);
      answer(resumed, true);
    }
    expect(resumed.reviewDoneCount).toBe(10);
    expect(resumed.reviewTotal).toBe(10);
  });

  it("进度条的两个数落盘在 sessions.review 里（当天有效）", () => {
    const hash = "memory_review_bar_persist_hash";
    seedDue(hash, 3);

    const session = makeSession(ids.slice(0, 3), { hash, now: dayAfterBase });
    session.startReview();
    answer(session, true);

    const stored = loadStoredState(hash);
    expect(stored.memory?.sessions?.review?.day).toBe(dayKeyOf(dayAfterBase));
    expect(stored.memory?.sessions?.review?.doneIds).toEqual(session.reviewedIds);
    expect(session.reviewTotal).toBe(3);
  });

  it("答错后回到本轮：分母不跟着涨（进度条不会越走越远）", () => {
    const hash = "memory_review_bar_retry_hash";
    seedDue(hash, 2);

    const session = makeSession(ids.slice(0, 2), { hash, now: dayAfterBase });
    session.startReview();
    expect(session.reviewTotal).toBe(2);

    // 答错一张：它要重新连对 N 次才过，但今天要复习的仍然是 2 道。
    // 新口径下「答过」不等于「过关」：进度条分子不动，队列里还留着它。
    const failedId = session.currentQuestion!.id;
    answer(session, false);
    expect(session.reviewDoneCount).toBe(0);
    expect(session.reviewTotal).toBe(2);
    expect(session.appState.activePool.map((i) => i.id)).toContain(failedId);

    session.exitSession();
    const resumed = makeSession(ids.slice(0, 2), { hash, now: dayAfterBase });
    resumed.startReview();
    expect(resumed.reviewDoneCount).toBe(0);
    expect(resumed.reviewTotal).toBe(2);
    // 答错那道继续留在本轮，而且要连对 N 次（队列打散过，不一定是当前这一道）
    expect(resumed.reviewTarget[failedId]).toBe(3);
    expect(resumed.appState.activePool.map((i) => i.id)).toContain(failedId);
  });

  it("跨到下一个学习日：昨天的复习进度作废，进度条从新的一天重新数", () => {
    const hash = "memory_review_bar_expired_hash";
    seedDue(hash, 3);

    const session = makeSession(ids.slice(0, 3), { hash, now: dayAfterBase });
    session.startReview();
    answer(session, true);
    session.exitSession();
    expect(
      loadStoredState(hash).memory?.sessions?.review?.doneIds,
    ).toHaveLength(1);

    // 第二天：昨天过的那道卡已经不在今天到期里，进度条是 0 / 2
    const nextDay = makeSession(ids.slice(0, 3), { hash, now: twoDaysAfterBase });
    expect(nextDay.dueCount).toBe(2);
    nextDay.startReview();
    expect(nextDay.reviewDoneCount).toBe(0);
    expect(nextDay.reviewTotal).toBe(2);
  });

  it("线上数据复现：盘上队列 38 道、今天只到期 3 道 → 进度条 1 / 4，不是 1 / 39", () => {
    const hash = "memory_review_stale_queue_hash";
    const today = studyDay(dayAfterBase);
    const future = addDays(today, 40);
    // a / b / c 今天到期；d…j 是被推到未来的（旧队列把它们留在盘上）；
    // z 今天已经过了一次（分子那 1 道）；m 已掌握但还赖在旧队列里
    const dueIds = ["a", "b", "c"];
    const futureIds = ["d", "e", "f", "g", "h", "i", "j"];
    const allIds = [...dueIds, ...futureIds, "z", "m"];
    saveState(hash, {
      ...emptyState(),
      masteredIds: ["m"],
      memory: {
        progress: {
          ...Object.fromEntries(
            dueIds.map((id) => [
              id,
              { ...createReviewProgress(BASE_TIME), level: 4, nextDue: today },
            ]),
          ),
          ...Object.fromEntries(
            futureIds.map((id) => [
              id,
              { ...createReviewProgress(BASE_TIME), level: 7, nextDue: future },
            ]),
          ),
          z: { ...createReviewProgress(BASE_TIME), level: 6, nextDue: future },
          m: { state: "mastered", level: 0, streak: 0, nextDue: 0, lapses: 0 },
        },
        settings: createDefaultMemorySettings(),
        sessions: {
          review: createReviewSession({
            day: dayKeyOf(dayAfterBase),
            // 旧版本跨天续做时越滚越大的那条队列：今天到期的 + 已推到未来的 + 已掌握
            queue: [...dueIds, ...futureIds, "m"],
            currentId: "a",
            doneIds: ["z"],
            touchedIds: ["z"],
          }),
        },
      },
    });

    const session = makeSession(allIds, { hash, now: dayAfterBase });

    // 首页：今天只有 3 道
    expect(session.dueCount).toBe(3);
    expect(session.reviewableCount).toBe(3);
    // 进度条分母 = 今天过关的 1 + 今天还能复习的 3（不是盘上那条 38 道的队列）
    expect(session.reviewDoneCount).toBe(1);
    expect(session.reviewTotal).toBe(4);

    session.startReview();
    expect(session.run).toBe("reviewing");
    expect(session.appState.activePool.map((item) => item.id).sort()).toEqual(
      [...dueIds].sort(),
    );
    expect(session.reviewDoneCount).toBe(1);
    expect(session.reviewTotal).toBe(4);

    // 开轮时把盘上那份队列收敛掉：再存一次就只剩今天这一批
    expect(
      loadStoredState(hash).memory?.sessions?.review?.queue.sort(),
    ).toEqual([...dueIds].sort());
  });

  it("跨天不把昨天队列里已经推到未来的卡带进今天", () => {
    const hash = "memory_review_rollover_future_hash";
    const today = studyDay(dayAfterBase);
    const future = addDays(today, 40);
    const dueIds = ["a", "b"];
    const futureIds = ["c", "d", "e"];
    const allIds = [...dueIds, ...futureIds];
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {
          ...Object.fromEntries(
            dueIds.map((id) => [
              id,
              { ...createReviewProgress(BASE_TIME), level: 5, nextDue: today },
            ]),
          ),
          ...Object.fromEntries(
            futureIds.map((id) => [
              id,
              { ...createReviewProgress(BASE_TIME), level: 7, nextDue: future },
            ]),
          ),
        },
        settings: createDefaultMemorySettings(),
        sessions: {
          review: createReviewSession({
            day: addDayKeys(dayKeyOf(dayAfterBase), -1),
            queue: [...dueIds, ...futureIds],
            currentId: "c",
            doneIds: ["x"],
          }),
        },
      },
    });

    const session = makeSession(allIds, { hash, now: dayAfterBase });
    expect(session.reviewableCount).toBe(2);
    // 今天还没进过复习，进度条还没开始（分子分母都为 0）

    session.startReview();
    expect(session.reviewTotal).toBe(2);
    expect(session.appState.activePool.map((item) => item.id).sort()).toEqual(
      [...dueIds].sort(),
    );
    // 昨天停在哪张只当提示：它今天不到期就不会排进来
    expect(session.currentQuestion?.id).not.toBe("c");
  });

  it("复习收尾（队列走完）后，今天复习过的那份记录还在", () => {
    const hash = "memory_review_bar_finish_hash";
    seedDue(hash, 1);

    const session = makeSession(ids.slice(0, 1), { hash, now: dayAfterBase });
    session.startReview();
    answer(session, true);
    expect(session.run).toBe("idle");
    expect(session.reviewDoneCount).toBe(1);

    // 今天再点一次「复习」：没有到期的了，不会又冒出一轮
    session.startReview();
    expect(session.run).toBe("idle");
    expect(
      loadStoredState(hash).memory?.sessions?.review?.doneIds,
    ).toHaveLength(1);
  });

  it("重置进度会把复习进度一起清掉", () => {
    const hash = "memory_review_bar_reset_hash";
    seedDue(hash, 3);

    const session = makeSession(ids.slice(0, 3), { hash, now: dayAfterBase });
    session.startReview();
    answer(session, true);
    session.reset();

    expect(loadStoredState(hash).memory?.sessions?.review).toBeUndefined();
    expect(session.reviewDoneCount).toBe(0);
    expect(session.reviewTotal).toBe(0);
  });

  // ── 线上真实数据复现（用户那份 json） ──────────────────────────────────
  //
  // 症状：复习完一轮退出，首页说「今天有 12 道待复习」，点「复习」却弹
  // 「今天没有需要复习的题目」——**入口直接点不开**。
  // 根因：首页数的是「到期」（dueCount），而 startReview 用的是另一套判据，
  // 于是「12 道全都在今天复习过」时两边各说各话。现在两边共用
  // `reviewQueueToday() - doneIds`：首页说几道，点进去就是几道。
  it("到期 12 道且全在今天复习过：首页与复习入口的数字一致", () => {
    const hash = "memory_review_all_done_today_hash";
    // 用户那份数据：12 道到期、nextDue 都 ≤ 今天，且 12 道全部记在今天过关
    const dueIds = [
      "1-6",
      "1-7",
      "1-8",
      "2-7",
      "2-8",
      "2-9",
      "2-10",
      "2-16",
      "2-17",
      "2-18",
      "2-19",
      "2-20",
    ];
    const today = studyDay(dayAfterBase);
    const dueProgress = Object.fromEntries(
      dueIds.map((id) => [
        id,
        // level 5 的间隔是 16 天；这里直接压成「今天到期」，等价于用户那份
        // nextDue ≤ 今天的状态
        { ...createReviewProgress(BASE_TIME), level: 5, nextDue: today },
      ]),
    );
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: dueProgress,
        settings: createDefaultMemorySettings(),
        // 那一轮复习把 12 道全过了一遍（还有 2 道是别的原因没到期，一起记着）
        sessions: {
          review: createReviewSession({
            day: dayKeyOf(dayAfterBase),
            queue: [],
            doneIds: [...dueIds, "2-15", "2-6"],
            touchedIds: [...dueIds, "2-15", "2-6"],
          }),
        },
      },
    });

    const session = makeSession(dueIds, { hash, now: dayAfterBase });

    // 到期还是 12 道（`dueCount` 是「今天到期」的原义）
    expect(session.dueCount).toBe(12);
    // 但这 12 道今天都已经过关了 → 首页的「待复习」是 0
    expect(session.reviewableCount).toBe(0);

    // 点「复习」：同样说「今天没有需要复习的题目」——和首页的数字一致
    const toasts: string[] = [];
    const clickable = makeSession(dueIds, {
      hash,
      now: dayAfterBase,
      toast: (title) => toasts.push(title),
    });
    clickable.startReview();
    expect(toasts).toContain("今天没有需要复习的题目");
    expect(clickable.run).toBe("idle");

    // 只过了一半（12 道里过了 5 道）：首页与入口都该是 7 道
    const halfHash = "memory_review_half_done_hash";
    saveState(halfHash, {
      ...emptyState(),
      memory: {
        progress: dueProgress,
        settings: createDefaultMemorySettings(),
        sessions: {
          review: createReviewSession({
            day: dayKeyOf(dayAfterBase),
            queue: [],
            doneIds: dueIds.slice(0, 5),
            touchedIds: dueIds.slice(0, 5),
          }),
        },
      },
    });
    const half = makeSession(dueIds, { hash: halfHash, now: dayAfterBase });
    expect(half.reviewableCount).toBe(7);
    half.startReview();
    expect(half.run).toBe("reviewing");
    expect(half.appState.activePool).toHaveLength(7);
    // 进度条接着今天那份数走：分母 = 已过关的 5 + 队列里的 7
    expect(half.reviewDoneCount).toBe(5);
    expect(half.reviewTotal).toBe(12);
  });
});

describe("记忆模式：模糊", () => {
  it("学习流：模糊既不加连对也不清零，够次数前学不出来", () => {
    const session = makeSession(["a"]);
    session.startLearning();

    // 连对 2 次（N = 3）后来一次模糊：次数保持 2
    answerKind(session, "know");
    answerKind(session, "know");
    expect(session.progress.a.streak).toBe(2);

    answerKind(session, "fuzzy");
    expect(session.progress.a.state).toBe("learning");
    expect(session.progress.a.streak).toBe(2);
    expect(session.progress.a.lapses).toBe(0);
    expect(session.run).toBe("learning");

    // 再连对一次才到 3 → 毕业
    answerKind(session, "know");
    expect(session.progress.a.state).toBe("reviewing");
    expect(session.progress.a.level).toBe(1);
  });

  it("学习流：模糊不清零已有的连对（对照「忘记」）", () => {
    const session = makeSession(["a"]);
    session.startLearning();
    answerKind(session, "know");
    expect(session.progress.a.streak).toBe(1);

    answerKind(session, "fuzzy");
    expect(session.progress.a.streak).toBe(1);

    answerKind(session, "forget");
    expect(session.progress.a.streak).toBe(0);
  });

  it("复习流：模糊调高难度并按 FSRS Hard 安排巩固间隔（不算答错）", () => {
    const hash = "memory_fuzzy_level_hash";
    const before = {
      ...createReviewProgress(BASE_TIME),
      level: 4,
      stability: 8,
      difficulty: 5.28,
      lastReview: addDays(studyDay(BASE_TIME), -8),
      nextDue: studyDay(BASE_TIME),
    };
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: { a: before },
        settings: createDefaultMemorySettings(),
      },
    });

    const session = makeSession(["a"], { hash, now: BASE_TIME });
    session.startReview();
    answerKind(session, "fuzzy");

    expect(session.progress.a.state).toBe("reviewing");
    expect(session.progress.a.difficulty).toBeGreaterThan(before.difficulty);
    expect(session.progress.a.nextDue).toBeGreaterThan(studyDay(BASE_TIME));
    // 模糊比干净答对增长得明显更保守
    const goodNext = advanceReview(before, 90, BASE_TIME, 0.9);
    expect(effectiveStability(session.progress.a)).toBeLessThan(
      effectiveStability(goodNext),
    );
    // 模糊不算答错（lapses 不动）
    expect(session.progress.a.lapses).toBe(0);
  });

  it("复习流：第 1 级模糊调高难度并推到将来（间隔短于知道）", () => {
    const hash = "memory_fuzzy_level1_hash";
    const before = {
      ...createReviewProgress(BASE_TIME),
      lastReview: addDays(studyDay(BASE_TIME), -1),
      nextDue: studyDay(BASE_TIME),
    };
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: { a: before },
        settings: createDefaultMemorySettings(),
      },
    });

    const session = makeSession(["a"], { hash, now: BASE_TIME });
    session.startReview();
    answerKind(session, "fuzzy");

    expect(session.progress.a.level).toBe(1);
    expect(session.progress.a.nextDue).toBeGreaterThan(studyDay(BASE_TIME));
    const goodNext = advanceReview(before, 90, BASE_TIME, 0.9);
    expect(session.progress.a.nextDue).toBeLessThan(goodNext.nextDue);
  });

  it("复习流：模糊后本轮要重新连对 N 次，且完成时不再额外推进稳定性", () => {
    const hash = "memory_fuzzy_round_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {
          a: {
            ...createReviewProgress(BASE_TIME),
            level: 4,
            stability: 8,
            difficulty: 5.28,
            lastReview: addDays(studyDay(BASE_TIME), -8),
            nextDue: studyDay(BASE_TIME),
          },
        },
        settings: createDefaultMemorySettings(),
      },
    });

    const session = makeSession(["a"], { hash, now: BASE_TIME });
    session.startReview();
    answerKind(session, "fuzzy");
    const afterFuzzyDue = session.progress.a.nextDue;
    const afterFuzzyStability = session.progress.a.stability;

    // 本轮目标提到 N=3：连对 2 次还不算复习完
    expect(session.requiredStreak).toBe(3);
    answerKind(session, "know");
    expect(session.reviewStreak).toBe(1);
    expect(session.run).toBe("reviewing");
    answerKind(session, "know");
    expect(session.reviewStreak).toBe(2);
    expect(session.run).toBe("reviewing");

    // 第 3 次连对 = 本轮复习完成；本轮降级过 → 不再额外推进稳定性
    answerKind(session, "know");
    expect(session.run).toBe("idle");
    expect(session.progress.a.stability).toBe(afterFuzzyStability);
    expect(session.progress.a.nextDue).toBe(afterFuzzyDue);
    // 待办也清掉了
    expect(
      loadStoredState(hash).memory?.sessions?.review?.targets,
    ).toEqual({});
  });

  it("复习流：同轮内「模糊 → 忘记 → 忘记」只按最严重的一次忘记结算，不叠加 D/S/lapses", () => {
    const hash = "memory_penalty_no_stack_hash";
    const initial = {
      ...createReviewProgress(BASE_TIME),
      level: 3,
      stability: 14,
      difficulty: 5.26,
      lastReview: addDays(studyDay(BASE_TIME), -14),
      nextDue: studyDay(BASE_TIME),
      lapses: 0,
    };
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: { a: initial },
        settings: createDefaultMemorySettings(),
      },
    });

    const expectedSingleForget = resetReview(initial, BASE_TIME, 1, 0.9);

    const session = makeSession(["a"], { hash, now: BASE_TIME });
    session.startReview();

    // 第 1 次：模糊
    answerKind(session, "fuzzy");
    expect(session.progress.a.lapses).toBe(0);
    // 第 2 次：忘记（比模糊更严重 → 改按入轮基准结算 1 次忘记）
    answerKind(session, "forget");
    expect(session.progress.a.lapses).toBe(1);
    expect(session.progress.a.difficulty).toBe(expectedSingleForget.difficulty);
    expect(session.progress.a.stability).toBe(expectedSingleForget.stability);
    expect(session.progress.a.nextDue).toBe(expectedSingleForget.nextDue);
    // 第 3 次：再点忘记（同级不叠加，只清零轮内连对）
    answerKind(session, "know");
    expect(session.reviewStreak).toBe(1);
    answerKind(session, "forget");
    expect(session.reviewStreak).toBe(0);
    expect(session.progress.a.lapses).toBe(1);
    expect(session.progress.a.difficulty).toBe(expectedSingleForget.difficulty);
    expect(session.progress.a.stability).toBe(expectedSingleForget.stability);
    expect(session.progress.a.nextDue).toBe(expectedSingleForget.nextDue);

    // 连续 3 次知道完成本轮
    answerKind(session, "know");
    answerKind(session, "know");
    answerKind(session, "know");
    expect(session.run).toBe("idle");
    expect(session.progress.a.lapses).toBe(1);
    expect(session.progress.a.difficulty).toBe(expectedSingleForget.difficulty);
  });

  it("复习流：同轮内「忘记 → 模糊」保留更严重的忘记，不降级覆盖也不叠加", () => {
    const hash = "memory_penalty_keep_worst_hash";
    const initial = {
      ...createReviewProgress(BASE_TIME),
      level: 3,
      stability: 14,
      difficulty: 5.26,
      lastReview: addDays(studyDay(BASE_TIME), -14),
      nextDue: studyDay(BASE_TIME),
      lapses: 0,
    };
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: { a: initial },
        settings: createDefaultMemorySettings(),
      },
    });

    const expectedSingleForget = resetReview(initial, BASE_TIME, 1, 0.9);

    const session = makeSession(["a"], { hash, now: BASE_TIME });
    session.startReview();

    answerKind(session, "forget");
    answerKind(session, "fuzzy");
    expect(session.progress.a.lapses).toBe(1);
    expect(session.progress.a.difficulty).toBe(expectedSingleForget.difficulty);
    expect(session.progress.a.stability).toBe(expectedSingleForget.stability);
    expect(session.progress.a.nextDue).toBe(expectedSingleForget.nextDue);
  });

  it("复习流：模糊只算「答过」不算「过关」，待办落盘", () => {
    const hash = "memory_fuzzy_reviewed_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {
          a: { ...createReviewProgress(BASE_TIME), nextDue: studyDay(BASE_TIME) },
        },
        settings: createDefaultMemorySettings(),
      },
    });

    const session = makeSession(["a"], { hash, now: BASE_TIME });
    session.startReview();
    answerKind(session, "fuzzy");

    // 「答过」+1，但「过关」不算：这道卡还在队列里要重新连对 3 次
    expect(session.touchedCount).toBe(1);
    expect(session.reviewDoneCount).toBe(0);
    const stored = loadStoredState(hash);
    expect(stored.memory?.sessions?.review?.targets.a).toBe(3);
  });

  it("答案页改判：知道 → 模糊 → 忘记 → 知道，一步到位不叠加", () => {
    const session = makeSession(["a"]);
    session.startLearning();

    // 答「知道」
    session.selectedAnswers = [MEMORY_ANSWER_CODE.know];
    session.submit();
    flushSync();
    expect(session.answerKind).toBe("know");
    expect(session.progress.a.streak).toBe(1);
    expect(session.isCorrect).toBe(true);

    // 改判成模糊：连对回到提交前的 0，阶梯也不动（学习中本来就没有阶梯）
    session.changeAnswer("fuzzy");
    flushSync();
    expect(session.answerKind).toBe("fuzzy");
    expect(session.isCorrect).toBe(true);
    expect(session.progress.a.streak).toBe(0);
    expect(session.progress.a.lapses).toBe(0);

    // 再改判成忘记：只剩忘记的效果
    session.changeAnswer("forget");
    flushSync();
    expect(session.answerKind).toBe("forget");
    expect(session.isCorrect).toBe(false);
    expect(session.progress.a.streak).toBe(0);
    expect(session.progress.a.lapses).toBe(1);

    // 再改判回知道：撤销忘记的 lapses，连对回到 1
    session.changeAnswer("know");
    flushSync();
    expect(session.answerKind).toBe("know");
    expect(session.isCorrect).toBe(true);
    expect(session.progress.a.streak).toBe(1);
    expect(session.progress.a.lapses).toBe(0);
  });

  it("答案页改判：刚毕业的这道改判成模糊后要回到活动池，再改回知道重新毕业", () => {
    const hash = "memory_fuzzy_undo_graduate_hash";
    const session = makeSession(["a", "b"], { hash });
    session.updateBankSettings({ correctStreakToMaster: 3 });
    session.startLearning();

    const id = session.currentQuestion!.id;
    // 先把这道练到连对 2 次
    let guard = 0;
    while (
      (session.progress[id]?.streak ?? 0) < 2 &&
      session.run === "learning" &&
      guard++ < 30
    ) {
      answerKind(session, "know");
    }
    expect(session.progress[id].streak).toBe(2);
    expect(session.appState.activePool.some((i) => i.id === id)).toBe(true);

    // 下一次「知道」会当场毕业（离开 activePool、进入复习中）
    let guard2 = 0;
    while (session.currentQuestion?.id !== id && guard2++ < 30) {
      answerKind(session, "fuzzy");
    }
    session.selectedAnswers = [MEMORY_ANSWER_CODE.know];
    session.submit();
    flushSync();
    expect(session.progress[id].state).toBe("reviewing");
    expect(session.appState.activePool.some((i) => i.id === id)).toBe(false);

    // 改判成模糊：毕业被撤销，回到活动池继续学，连对退回 2
    session.changeAnswer("fuzzy");
    flushSync();
    expect(session.progress[id].state).toBe("learning");
    expect(session.progress[id].streak).toBe(2);
    expect(session.appState.activePool.some((i) => i.id === id)).toBe(true);

    // 再改判回知道：按判分前快照重新毕业
    session.changeAnswer("know");
    flushSync();
    expect(session.progress[id].state).toBe("reviewing");
    expect(session.appState.activePool.some((i) => i.id === id)).toBe(false);
  });

  it("答案页改判：答「模糊」后可改判成忘记，也可改回知道", () => {
    const session = makeSession(["a"]);
    session.startLearning();

    session.selectedAnswers = [MEMORY_ANSWER_CODE.fuzzy];
    session.submit();
    flushSync();
    expect(session.answerKind).toBe("fuzzy");

    session.changeAnswer("fuzzy");
    flushSync();
    expect(session.answerKind).toBe("fuzzy");

    session.changeAnswer("forget");
    flushSync();
    expect(session.answerKind).toBe("forget");
    expect(session.progress.a.lapses).toBe(1);

    session.changeAnswer("know");
    flushSync();
    expect(session.answerKind).toBe("know");
    expect(session.progress.a.lapses).toBe(0);
    expect(session.progress.a.streak).toBe(1);
  });
});

describe("记忆模式：复习流答案页双向改判", () => {
  it("复习流：模糊保留已有轮内连对；答案页「知道 → 模糊」回退多算的连对", () => {
    const hash = "memory_review_fuzzy_rewind_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {
          a: { ...createReviewProgress(BASE_TIME), level: 3, nextDue: studyDay(BASE_TIME) },
        },
        settings: createDefaultMemorySettings(),
      },
    });
    const session = makeSession(["a"], { hash, now: BASE_TIME });
    session.startReview();

    // 先忘记一次把本轮目标提到 3，再答对一次积累连对 = 1
    answerKind(session, "forget");
    answerKind(session, "know");
    expect(session.reviewStreak).toBe(1);

    // 下一轮先答「知道」（连对暂升到 2），答案页改判「模糊」应回退到 1 而非 2 或 0
    session.selectedAnswers = [MEMORY_ANSWER_CODE.know];
    session.submit();
    flushSync();
    expect(session.reviewStreak).toBe(2);

    session.changeAnswer("fuzzy");
    flushSync();
    expect(session.reviewStreak).toBe(1);
  });

  it("复习流：误点「忘记」后在答案页改回「知道」，撤销降级与失败标记并正常推进稳定性", () => {
    const hash = "memory_review_upgrade_from_forget_hash";
    const initialCard = {
      ...createReviewProgress(addDays(BASE_TIME, -10)),
      level: 3,
      stability: 10,
      difficulty: 5,
      reps: 3,
      lapses: 0,
      lastReview: addDays(BASE_TIME, -10),
      nextDue: studyDay(BASE_TIME),
    };
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: { a: initialCard },
        settings: createDefaultMemorySettings(),
      },
    });
    const session = makeSession(["a"], { hash, now: BASE_TIME });
    session.startReview();

    // 误点忘记：lapses + 1、本轮目标提高、记录失败
    session.pick("forget");
    flushSync();
    expect(session.answerKind).toBe("forget");
    expect(session.progress.a.lapses).toBe(1);
    expect(session.reviewTarget.a).toBeGreaterThan(1);

    // 答案页改回「知道」：撤销忘记的降级与目标提升，恢复入轮前进度并计入连对
    session.changeAnswer("know");
    flushSync();
    expect(session.answerKind).toBe("know");
    expect(session.progress.a.lapses).toBe(0);
    expect(session.progress.a.stability).toBe(initialCard.stability);
    expect(session.reviewTarget.a).toBeUndefined();
    expect(session.reviewStreak).toBe(1);

    // 点下一题：正常完成本轮复习并推进稳定性
    session.advanceQuestionFlow();
    flushSync();
    expect(session.run).toBe("idle");
    expect(session.progress.a.lapses).toBe(0);
    expect(session.progress.a.stability).toBeGreaterThan(initialCard.stability);
  });
});

// ---------------------------------------------------------------------------
// 总览里的「标熟」与答题区的「结束本轮」：两个都在总览 / 容器那边触发，
// 但状态变迁全在会话层，所以在这里钉住不变量
// ---------------------------------------------------------------------------

/** 今天到期的一张复习卡（`createReviewProgress` 排的是明天，用不了） */
function dueCard(): MemoryProgressMap[string] {
  return { ...createReviewProgress(BASE_TIME), nextDue: studyDay(BASE_TIME) };
}
