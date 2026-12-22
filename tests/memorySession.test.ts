import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { flushSync } from "svelte";
import { MemorySession } from "../src/features/memory/MemorySession.svelte";
import {
  addDays,
  advanceReview,
  createLearningProgress,
  createReviewProgress,
  diffDays,
  effectiveDifficulty,
  effectiveStability,
  graduateDaysForSettings,
  isDue,
  legacyGraduateLevelToReviews,
  legacyIntervalDays,
  overdueDays,
  previewMemoryPlan,
  resetReview,
  reviewProgress,
  startOfDay,
  stateOf,
  studyDay,
} from "../src/features/memory/algorithm";
import {
  createDefaultMemorySettings,
  sanitizeMemorySettings,
} from "../src/features/memory/settings";
import { normalizeMemoryProgress } from "../src/features/memory/normalize";
import { dayKeyOf, addDayKeys } from "../src/features/memory/day";
import { createReviewSession } from "../src/features/memory/session";
import { MEMORY_ANSWER_CODE } from "../src/quiz/types/memory/logic";
import { loadStoredState, saveState } from "../src/store";
import { memoryStatusLabel } from "../src/features/memory/status";
import { STORAGE_PREFIX_STATE } from "../src/config";
import { exportProgress } from "../src/features/importExport";
import { readProgressFromClipboard } from "../src/features/quiz/progressActions";
import {
  GlobalSettingsStore,
  globalSettingsStore,
} from "../src/features/globalSettings.svelte";
import { devNow } from "../src/features/memory/devClock";
import type { MemoryBank } from "../src/source/types";
import type {
  MemoryProgressMap,
  MemoryQuestion,
  StoredState,
} from "../src/types";

// startImport 走剪贴板：用一个可改写的假实现，测试里塞进导出的进度串
const clipboard = vi.hoisted(() => ({ text: "" }));
vi.mock("clipboard-polyfill", () => ({
  writeText: vi.fn(async (text: string) => {
    clipboard.text = text;
  }),
  readText: vi.fn(async () => clipboard.text),
}));

const BASE_TIME = new Date(2025, 0, 1, 10, 30, 0).getTime();
const DAY = 86_400_000;

function mq(id: string): MemoryQuestion {
  return { id, type: "memory", question: `题-${id}`, answer: `答-${id}` };
}

function makeBank(ids: string[], id = "memory_test_hash"): MemoryBank {
  return { id, name: "记忆题库", mode: "memory", questions: ids.map(mq) };
}

function emptyState(): StoredState {
  return {
    masteredIds: [],
    masteredMistakes: {},
    activePool: [],
    currentRound: 0,
    filterType: "all",
    settings: {
      activePoolSize: 25,
      correctStreakToMaster: 3,
      correctStreakAfterMistake: 4,
      selectionMode: "random",
      notifyNewQuestionInPool: false,
    },
    ui: { progressFocused: false, showPool: false },
  };
}

/** 新建一个 session；now 固定成给定时间。 */
function makeSession(
  ids: string[],
  options: {
    now?: number;
    hash?: string;
    now2?: () => number;
    toast?: (title: string, description?: string, variant?: string) => void;
    /** 注入一份独立的全局设置；不传就用内存单例（多数用例的默认） */
    store?: GlobalSettingsStore;
  } = {},
): MemorySession {
  const fixedNow = options.now ?? BASE_TIME;
  return new MemorySession(
    makeBank(ids, options.hash),
    {
      flash: () => {},
      toast: options.toast ?? (() => {}),
    },
    options.store ?? globalSettingsStore,
    { now: options.now2 ?? (() => fixedNow) },
  );
}

/** 走一道卡：自评（1=知道 / 0=忘记）+ 提交 + 下一题。 */
function answer(session: MemorySession, knows: boolean): void {
  answerKind(session, knows ? "know" : "forget");
}

/** 走一道卡：三选自评（知道 / 模糊 / 忘记）+ 提交 + 下一题。 */
function answerKind(session: MemorySession, kind: "know" | "fuzzy" | "forget"): void {
  session.selectedAnswers = [MEMORY_ANSWER_CODE[kind]];
  session.submit();
  flushSync();
  session.advanceQuestionFlow();
  flushSync();
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
});

// ---------------------------------------------------------------------------
// 1. 算法：间隔曲线
// ---------------------------------------------------------------------------

describe("记忆模式：FSRS 间隔曲线与老数据迁移", () => {
  it("首夜 1 天验货后，默认 90% 留存率 4 次复习按 FSRS-5 拉开间隔", () => {
    const plan = previewMemoryPlan(4, 0.9);
    // 第 1 次固定 1 天，随后约 4 → 14 → 43 天
    expect(plan.intervals).toHaveLength(4);
    expect(plan.intervals[0]).toBe(1);
    expect(plan.intervals[1]).toBeGreaterThanOrEqual(3);
    expect(plan.intervals[1]).toBeLessThanOrEqual(5);
    expect(plan.totalDays).toBe(
      plan.intervals.reduce((a, b) => a + b, 0),
    );
    // 更高留存率间隔更密、总天数更短；更低留存率间隔更疏、总天数更长
    const strict = previewMemoryPlan(4, 0.95);
    const relaxed = previewMemoryPlan(4, 0.85);
    expect(strict.intervals).toHaveLength(4);
    expect(relaxed.intervals).toHaveLength(4);
    expect(strict.totalDays).toBeLessThan(relaxed.totalDays);
  });

  it("老数据无损迁移：legacyIntervalDays 与 legacyGraduateLevelToReviews 保持合理映射", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(legacyIntervalDays)).toEqual([
      1, 2, 4, 8, 16, 32, 64,
    ]);
    expect(legacyIntervalDays(10)).toBe(512);
    expect(legacyGraduateLevelToReviews(4)).toBe(2);
    expect(legacyGraduateLevelToReviews(6)).toBe(3);
    expect(legacyGraduateLevelToReviews(7)).toBe(4);
    expect(legacyGraduateLevelToReviews(8)).toBe(5);
    expect(legacyGraduateLevelToReviews(10)).toBe(7);

    const legacyCard = {
      state: "reviewing" as const,
      level: 5,
      streak: 0,
      nextDue: addDays(startOfDay(BASE_TIME), 16),
      lapses: 2,
    };
    expect(effectiveStability(legacyCard)).toBe(16);
    expect(effectiveDifficulty(legacyCard)).toBeGreaterThan(5.5);
  });

  it("日期推进按本地自然日计算", () => {
    const jan1 = startOfDay(new Date(2025, 0, 1, 23, 59).getTime());
    expect(new Date(addDays(jan1, 31)).getDate()).toBe(1);
    expect(new Date(addDays(jan1, 32)).getMonth()).toBe(1);
  });

  it("一天从凌晨 5 点开始：5 点前算前一天，5 点后算次日", () => {
    const jan10 = startOfDay(new Date(2025, 0, 10, 12, 0).getTime());
    // 凌晨 4:59 还是 1 月 9 日
    expect(studyDay(jan10 + 4 * 3600_000 + 59 * 60_000)).toBe(
      addDays(jan10, -1),
    );
    // 早上 5:00 起算 1 月 10 日
    expect(studyDay(jan10 + 5 * 3600_000)).toBe(jan10);
    expect(studyDay(jan10 + 23 * 3600_000)).toBe(jan10);
  });

  it("到期判断也按凌晨 5 点换日", () => {
    // nextDue = 1 月 10 日（日期锚点）
    const item = {
      ...createReviewProgress(BASE_TIME),
      nextDue: startOfDay(new Date(2025, 0, 10, 12, 0).getTime()),
    };
    const jan10 = startOfDay(new Date(2025, 0, 10, 12, 0).getTime());

    // 1 月 10 日凌晨 3 点：还算 1 月 9 日 → 没到期
    expect(isDue(item, jan10 + 3 * 3600_000)).toBe(false);
    expect(overdueDays(item, jan10 + 3 * 3600_000)).toBe(0);
    // 1 月 10 日早上 6 点：到期
    expect(isDue(item, jan10 + 6 * 3600_000)).toBe(true);
    expect(overdueDays(item, jan10 + 6 * 3600_000)).toBe(0);
    // 1 月 11 日凌晨 3 点：还算 1 月 10 日 → 逾期 0 天
    expect(overdueDays(item, jan10 + 24 * 3600_000 + 3 * 3600_000)).toBe(0);
    // 1 月 11 日早上 6 点：逾期 1 天
    expect(overdueDays(item, jan10 + 24 * 3600_000 + 6 * 3600_000)).toBe(1);
  });

  it("凌晨 2 点学出来的卡：那还算「昨天」，所以凌晨 5 点就到期", () => {
    const jan10 = startOfDay(new Date(2025, 0, 10, 12, 0).getTime());
    // 1 月 11 日凌晨 2 点（学习日仍是 1 月 10 日）
    const lateNight = jan10 + 24 * 3600_000 + 2 * 3600_000;
    const item = createReviewProgress(lateNight);
    // 锚点统一为「明天」= 1 月 11 日这个学习日，它从凌晨 5 点开始
    expect(item.nextDue).toBe(jan10 + 24 * 3600_000);
    expect(isDue(item, lateNight)).toBe(false);
    expect(isDue(item, jan10 + 24 * 3600_000 + 5 * 3600_000)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 2. 算法：状态流转
// ---------------------------------------------------------------------------

describe("记忆模式：状态流转", () => {
  it("新学出来的题进入复习中，默认锚点为明天（第 1 天）", () => {
    const progress = createReviewProgress(BASE_TIME);
    expect(progress.state).toBe("reviewing");
    expect(progress.level).toBe(1);
    expect(progress.nextDue).toBe(addDays(startOfDay(BASE_TIME), 1));
    expect(stateOf(progress)).toBe("reviewing");
  });

  it("答对按 FSRS 推进稳定性；达到毕业稳定性阈值后变成已掌握", () => {
    let now = BASE_TIME;
    let progress = createReviewProgress(now);
    let steps = 0;
    while (progress.state === "reviewing" && steps < 10) {
      now = progress.nextDue + 6 * 3600_000;
      const prevStability = effectiveStability(progress);
      progress = advanceReview(progress, 90, now, 0.9);
      steps += 1;
      if (progress.state === "reviewing") {
        expect(effectiveStability(progress)).toBeGreaterThan(prevStability);
      }
    }
    expect(progress.state).toBe("mastered");
    expect(progress.nextDue).toBe(0);
    expect(progress.stability).toBeUndefined();
    expect(steps).toBeLessThanOrEqual(5);
  });

  it("逾期后答对获得更大的稳定性增益（间隔效应）", () => {
    const start = createReviewProgress(BASE_TIME);
    const day1 = addDays(startOfDay(BASE_TIME), 1) + 6 * 3600_000;
    const after1 = advanceReview(start, 90, day1, 0.9);
    const onTime = advanceReview(
      after1,
      90,
      after1.nextDue + 6 * 3600_000,
      0.9,
    );
    const overdue = advanceReview(
      after1,
      90,
      addDays(after1.nextDue, 10) + 6 * 3600_000,
      0.9,
    );
    expect(effectiveStability(overdue)).toBeGreaterThan(
      effectiveStability(onTime),
    );
  });

  it("成熟卡遗忘后保留部分底层稳定性（不再一刀切打回 1 天）", () => {
    const mature = {
      state: "reviewing" as const,
      level: 4,
      streak: 0,
      nextDue: startOfDay(BASE_TIME),
      lapses: 0,
      stability: 45,
      difficulty: 5.28,
      lastReview: addDays(startOfDay(BASE_TIME), -45),
    };
    const failed = resetReview(mature, BASE_TIME);
    expect(failed.state).toBe("reviewing");
    expect(failed.level).toBe(1);
    expect(failed.lapses).toBe(1);
    expect(effectiveStability(failed)).toBeGreaterThan(1);
    expect(effectiveStability(failed)).toBeLessThan(45);
  });

  it("答错归零：留在复习中，level 回到 1", () => {
    let progress = advanceReview(createReviewProgress(BASE_TIME), 90, BASE_TIME);
    const failed = resetReview(progress, BASE_TIME);
    expect(failed.state).toBe("reviewing");
    expect(failed.level).toBe(1);
    expect(failed.lapses).toBe(1);
  });

  it("未到期不算 due，逾期天数可算", () => {
    const progress = createReviewProgress(BASE_TIME, 1);
    expect(isDue(progress, BASE_TIME)).toBe(false);
    expect(isDue(progress, BASE_TIME + DAY)).toBe(true);
    expect(overdueDays(progress, BASE_TIME + 3 * DAY)).toBe(2);
  });

  it("复习进度按对数稳定性单调递增并趋近 1", () => {
    expect(reviewProgress(createReviewProgress(BASE_TIME, 1), 90)).toBe(0);
    const early = reviewProgress(
      { ...createReviewProgress(BASE_TIME), stability: 4 },
      90,
    );
    const late = reviewProgress(
      { ...createReviewProgress(BASE_TIME), stability: 45 },
      90,
    );
    expect(early).toBeGreaterThan(0);
    expect(late).toBeGreaterThan(early);
    expect(late).toBeLessThan(1);
  });
});

// ---------------------------------------------------------------------------
// 3. 学习流
// ---------------------------------------------------------------------------

describe("记忆模式：学习流", () => {
  it("连续答对 3 次后进入复习中，本轮不再出现", () => {
    const session = makeSession(["a", "b"]);
    session.startLearning();
    expect(session.run).toBe("learning");

    // 每道卡要连续答对 3 次；队列顺序由算法决定（答对后出队、答错后回队尾），
    // 这里只驱动到本轮结束，再断言每道卡都毕业了。
    let guard = 0;
    while (session.run === "learning" && session.currentQuestion) {
      expect(guard++).toBeLessThan(20);
      answer(session, true);
    }

    expect(session.progress.a.state).toBe("reviewing");
    expect(session.progress.b.state).toBe("reviewing");
    // 两道一路知道的卡在 [1, 3] 窗口内（锚点第 1 天），两道都会落在 [1, 3] 天内
    expect([
      addDays(startOfDay(BASE_TIME), 1),
      addDays(startOfDay(BASE_TIME), 2),
      addDays(startOfDay(BASE_TIME), 3),
    ]).toContain(session.progress.a.nextDue);
    expect([
      addDays(startOfDay(BASE_TIME), 1),
      addDays(startOfDay(BASE_TIME), 2),
      addDays(startOfDay(BASE_TIME), 3),
    ]).toContain(session.progress.b.nextDue);
  });

  it("中途点「忘记」清零连对，本题在本轮稍后再来", () => {
    const session = makeSession(["a"]);
    session.startLearning();
    answer(session, true);
    answer(session, true);
    expect(session.progress.a.streak).toBe(2);

    session.selectedAnswers = [0];
    session.submit();
    flushSync();
    expect(session.showResult).toBe(true);
    expect(session.isCorrect).toBe(false);
    expect(session.progress.a.streak).toBe(0);

    session.advanceQuestionFlow();
    flushSync();
    // 本轮只有这一道，排到队尾后立刻又是它
    expect(session.run).toBe("learning");
    expect(session.currentQuestion?.id).toBe("a");
    expect(session.progress.a.streak).toBe(0);
  });

  it("答「知道」后发现记错了：点「答错记错」改判成答错", () => {
    const session = makeSession(["a"]);
    session.startLearning();
    session.selectedAnswers = [1];
    session.submit();
    flushSync();
    expect(session.isCorrect).toBe(true);
    expect(session.progress.a.streak).toBe(1);

    session.markAsWrong();
    flushSync();
    expect(session.isCorrect).toBe(false);
    expect(session.progress.a.streak).toBe(0);
    expect(session.currentStreak).toBe(0);
  });

  it("答「忘记」后没有反悔入口（isCorrect 已是 false）", () => {
    const session = makeSession(["a"]);
    session.startLearning();
    session.selectedAnswers = [0];
    session.submit();
    flushSync();
    expect(session.isCorrect).toBe(false);
    // 再点「答错记错」是空操作（session 里有 isCorrect 守卫）
    session.markAsWrong();
    flushSync();
    expect(session.isCorrect).toBe(false);
    // 学习流的「忘记」也计入累计答错次数（lapses 的口径就是「累计答错」）
    expect(session.progress.a.lapses).toBe(1);
    expect(session.progress.a.streak).toBe(0);
  });

  it("lapses 统计学习流的「忘记」，毕业进入复习时不清零", () => {
    const session = makeSession(["a"]);
    session.startLearning();

    answer(session, false);
    expect(session.progress.a.lapses).toBe(1);

    // 连对到门槛毕业：阶梯从 1 开始，但 lapses 要留着
    let guard = 0;
    while (
      session.progress.a?.state !== "reviewing" &&
      session.run === "learning" &&
      guard++ < 10
    ) {
      answer(session, true);
    }
    expect(session.progress.a.state).toBe("reviewing");
    expect(session.progress.a.level).toBe(1);
    expect(session.progress.a.lapses).toBe(1);
  });

  it("活动池按「顺序」挑入池，池内出题随机", () => {
    const session = makeSession(["a", "b", "c", "d", "e", "f"]);
    session.updateBankSettings({ selectionMode: "sequential" });
    session.updateMemorySettings({ roundTarget: 5 });
    session.startLearning();

    // 顺序 = 取题库最前面的 5 道入池
    expect(session.appState.activePool.map((i) => i.id).sort()).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
    // 池内出题随机：第一道不保证是 a，但一定是池里的题
    expect(["a", "b", "c", "d", "e"]).toContain(session.currentQuestion?.id);
  });

  it("每掌握一题就补一题进活动池；凑够一轮目标就结束本轮", () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
    const session = makeSession(ids);
    session.updateBankSettings({ selectionMode: "sequential" });
    session.updateMemorySettings({ roundTarget: 3 });
    session.startLearning();

    // 一道卡要连对 3 次才毕业；每道卡出现时都答「知道」
    const graduated = new Set<string>();
    let guard = 0;
    while (session.run === "learning" && session.currentQuestion) {
      expect(guard++).toBeLessThan(60);
      const id = session.currentQuestion.id;
      session.selectedAnswers = [1];
      session.submit();
      flushSync();
      if (session.progress[id]?.state === "reviewing") graduated.add(id);
      session.advanceQuestionFlow();
      flushSync();
      // 池子始终维持本轮目标数量（掌握一题补一题）
      if (session.run === "learning") {
        expect(session.appState.activePool.length).toBe(3);
      }
    }

    // 本轮掌握 3 题就结束（roundTarget = 3），计数归零
    expect(session.run).toBe("idle");
    expect(graduated.size).toBe(3);
    expect(session.roundMastered).toBe(0);
  });

  it("没有新题时给出提示、不进入答题流", () => {
    const hash = "memory_empty_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: { a: createReviewProgress(BASE_TIME) },
        settings: createDefaultMemorySettings(),
      },
    });
    const session = makeSession(["a"], { hash });
    session.startLearning();
    expect(session.run).toBe("idle");
    expect(session.newCount).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 3b. 每轮限定题数（lockRoundPool）
// ---------------------------------------------------------------------------

describe("记忆模式：每轮限定题数", () => {
  /** 开一轮「每轮限定题数」的学习轮（顺序模式，挑哪几道因此是可预期的）。 */
  function startLocked(
    ids: string[],
    target: number,
    options: { hash?: string; toast?: (t: string, d?: string) => void } = {},
  ): MemorySession {
    const session = makeSession(ids, options);
    session.updateBankSettings({ selectionMode: "sequential" });
    session.updateMemorySettings({ roundTarget: target, lockRoundPool: true });
    session.startLearning();
    return session;
  }

  it("开轮时挑一批（数量 = 目标每轮学习数）就定死，学会一道也不补新题", () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const session = startLocked(ids, 3);

    // 顺序模式：这一批 = 题库最前面的 3 道
    const starters = session.appState.activePool.map((i) => i.id).sort();
    expect(starters).toEqual(["a", "b", "c"]);
    expect([...session.round!.cardIds].sort()).toEqual(["a", "b", "c"]);

    // 每道卡要连对 3 次才毕业；学会一道池子就少一道，绝不补新的进来
    const everInPool = new Set(starters);
    const poolSizes: number[] = [];
    let guard = 0;
    while (session.run === "learning" && session.currentQuestion) {
      expect(guard++, "本轮该在有限次内结束").toBeLessThan(200);
      answer(session, true);
      poolSizes.push(session.appState.activePool.length);
      for (const item of session.appState.activePool) everInPool.add(item.id);
    }

    expect(session.run).toBe("idle");
    // 池子一路只减不增，最后空掉（对照关掉开关那一条：那边始终是满的）
    expect(poolSizes).toEqual([3, 3, 3, 3, 3, 3, 2, 1, 0]);
    // 全程只有这一批里那 3 道进过池子——没有 d / e / f 混进来
    expect([...everInPool].sort()).toEqual(["a", "b", "c"]);
    expect(session.appState.activePool).toEqual([]);
    // 一轮收尾后轮模型也清掉（下一轮重新挑）
    expect(session.round).toBeNull();
    // 学满目标：正常收尾（不是「没有更多新卡片了」）
    expect(session.newCount).toBeGreaterThan(0);
  });

  it("对照：关掉开关时同一份题库会一路补新题进来，而且池子始终是满的", () => {
    // 题库给足：一轮要掌握 8 道、每道得连对 3 次，池子又始终是满的，
    // 卡不够会因为「没候选」掉到 7 道（那条规矩在「每掌握一题就补一题」里已钉过）
    const ids = Array.from({ length: 26 }, (_, i) =>
      String.fromCharCode(97 + i),
    );
    const session = makeSession(ids);
    session.updateBankSettings({ selectionMode: "sequential" });
    // 目标给大一点，让本轮长到足以出现「补进来的新卡」（目标 3 时一轮只有
    // 9 次出题，补位的那两道还没轮到就结束了）
    session.updateMemorySettings({ roundTarget: 8 });
    session.startLearning();

    expect(session.appState.activePool.map((i) => i.id).sort()).toEqual([
      "a", "b", "c", "d", "e", "f", "g", "h",
    ]);

    // 池子始终维持本轮目标数量（掌握一题补一题）
    const everInPool = new Set(session.appState.activePool.map((i) => i.id));
    let guard = 0;
    while (session.run === "learning" && session.currentQuestion) {
      expect(guard++).toBeLessThan(400);
      answer(session, true);
      for (const item of session.appState.activePool) everInPool.add(item.id);
      // 只在真的还在这一轮里时查池子：最后一下会直接收尾，
      // 收尾时池子是要被清掉的（见 `endRoundPool`）
      if (session.run === "learning") {
        expect(session.appState.activePool.length).toBe(8);
      }
    }

    expect(session.run).toBe("idle");
    // 学会一道补一道：这一轮里进过池子的卡**比开轮那 8 道多**——
    // 「这次只刷这几道」开关关掉时就是这个行为（开着时全程只有那 8 道）
    expect(everInPool.size).toBeGreaterThan(8);
  });

  it("这一批里有卡没学出来：搁下这一轮后，下一轮重新挑（不复用上一轮那几道）", () => {
    const toasts: { title: string; description?: string }[] = [];
    const ids = ["a", "b", "c", "d", "e", "f"];
    const session = startLocked(ids, 3, {
      hash: "memory_locked_stuck_hash",
      toast: (title, description) => toasts.push({ title, description }),
    });
    expect(session.appState.activePool.map((i) => i.id).sort()).toEqual([
      "a",
      "b",
      "c",
    ]);

    // a、b 学会；c 一直答错（连对永远清零）→ 池子里只剩它一道
    let guard = 0;
    while (session.roundMastered < 2 && session.run === "learning") {
      expect(guard++).toBeLessThan(200);
      const id = session.currentQuestion!.id;
      answer(session, id !== "c");
    }
    expect(session.appState.activePool.map((i) => i.id)).toEqual(["c"]);

    // 卡住的那道不会自己消失：搁下这一轮（「结束本轮」）
    session.endRound();
    expect(session.run).toBe("idle");
    expect(session.roundMastered).toBe(0);
    expect(session.round).toBeNull();
    // 没学满就结束，不该报成功
    expect(toasts.some((t) => t.title === "本轮学习完成")).toBe(false);

    // 再开一轮：重新挑一批，还是满的 3 道
    session.startLearning();
    expect(session.run).toBe("learning");
    expect(session.appState.activePool.length).toBe(3);
    expect(session.round?.cardIds.length).toBe(3);
  });

  it("学到一半退出再进来：池子不重新灌满（这道卡不会被顶掉）", () => {
    const hash = "memory_locked_resume_hash";
    const ids = ["a", "b", "c", "d", "e", "f"];
    const session = startLocked(ids, 3, { hash });

    // 学出一道，池子从 3 道变 2 道
    let guard = 0;
    while (session.roundMastered === 0 && session.run === "learning") {
      expect(guard++).toBeLessThan(40);
      answer(session, true);
    }
    expect(session.roundMastered).toBe(1);
    expect(session.appState.activePool.length).toBe(2);
    session.exitSession();

    // 重新载入（等价于刷新页面）：这一批从盘上读回来，池子仍是 2 道、不补新题
    const reloaded = makeSession(ids, { hash });
    reloaded.startLearning();
    expect(reloaded.run).toBe("learning");
    expect(reloaded.appState.activePool.length).toBe(2);
    expect(reloaded.roundMastered).toBe(1);
    expect([...reloaded.round!.cardIds].sort()).toEqual(["a", "b", "c"]);
  });

  it("这一批落盘：保存后读得回来，关掉开关也不动已经开着的那一轮", () => {
    const hash = "memory_locked_persist_hash";
    const session = startLocked(["a", "b", "c", "d", "e", "f"], 3, { hash });
    const roundCardIds = () =>
      [
        ...(loadStoredState(hash).memory?.sessions?.learning?.round.cardIds ??
          []),
      ].sort();
    expect(roundCardIds()).toEqual(["a", "b", "c"]);

    // 中途关掉开关：设置落盘，但这一轮这一批还在（这一轮照旧按这一批走）
    session.updateMemorySettings({ lockRoundPool: false });
    expect(loadStoredState(hash).memory?.settings.lockRoundPool).toBe(false);
    expect(roundCardIds()).toEqual(["a", "b", "c"]);
  });

  it("旧进度净化：没写过这个字段就是关，只认真正的 true", () => {
    expect(
      sanitizeMemorySettings({ graduateLevel: 5 }).lockRoundPool,
    ).toBe(false);
    expect(
      sanitizeMemorySettings({ graduateLevel: 5, lockRoundPool: "yes" })
        .lockRoundPool,
    ).toBe(false);
    expect(
      sanitizeMemorySettings({ graduateLevel: 5, lockRoundPool: true })
        .lockRoundPool,
    ).toBe(true);
  });

  it("导入进度后本轮计数与这一批一起归零（备份里不带「本轮」状态）", async () => {
    const hash = "memory_locked_import_hash";
    const session = startLocked(["a", "b", "c", "d", "e", "f"], 3, { hash });
    expect(session.round?.cardIds.length).toBe(3);

    // 走真实路径：导出写进假剪贴板（mock 的 writeText 会存下来），再导入回来
    const ids = ["a", "b", "c", "d", "e", "f"];
    await session.exportProgress();
    // 导出前缀应为题目内容哈希，而非随机题库 ID
    const { hashQuestionsJson } = await import("../src/lib/hash");
    const expectedContentHash = await hashQuestionsJson(
      JSON.stringify(ids.map(mq)),
    );
    expect(clipboard.text.startsWith(`${expectedContentHash}.`)).toBe(true);
    await session.startImport();
    await session.commitImport();

    expect(session.roundMastered).toBe(0);
    expect(session.roundGoal).toBe(0);
    // 下一轮开轮时才重新挑，导入后不该留着上一轮那份
    expect(session.round).toBeNull();
    expect(loadStoredState(hash).round).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 4. 复习流
// ---------------------------------------------------------------------------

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
    const now = addDays(startOfDay(BASE_TIME), 1) + 6 * 60 * 60_000;
    const session = makeSession(["a"], { hash, now });
    expect(session.dueCount).toBe(1);

    session.startReview();
    expect(session.run).toBe("reviewing");
    answer(session, true);

    expect(session.progress.a.level).toBe(2);
    // 首夜 1 天答对后，FSRS-5 90% 留存率推进到约 4 天后
    expect(
      diffDays(addDays(startOfDay(BASE_TIME), 1), session.progress.a.nextDue),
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
    const now = addDays(startOfDay(BASE_TIME), 1) + 6 * 60 * 60_000;
    const session = makeSession(["a"], { hash, now });
    session.startReview();
    expect(session.progress.a.level).toBe(4);

    // 答错：掌握阶梯归零（明天从 1 天重来），本轮目标变成 N=3
    answer(session, false);
    expect(session.progress.a.level).toBe(1);
    expect(session.progress.a.lapses).toBe(1);
    expect(session.progress.a.nextDue).toBe(
      addDays(startOfDay(BASE_TIME), 2),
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
      addDays(startOfDay(BASE_TIME), 2),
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
    const now = addDays(startOfDay(BASE_TIME), 1) + 6 * 60 * 60_000;
    const session = makeSession(["a"], { hash, now });
    session.startReview();

    // 答错：阶梯归零 + 明天到期
    session.selectedAnswers = [0];
    session.submit();
    flushSync();
    expect(session.progress.a.level).toBe(1);
    expect(session.progress.a.nextDue).toBe(
      addDays(startOfDay(BASE_TIME), 2),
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
      addDays(startOfDay(BASE_TIME), 2),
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
    const now = addDays(startOfDay(BASE_TIME), 1) + 6 * 60 * 60_000;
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
      addDays(startOfDay(BASE_TIME), 2),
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
    const now = addDays(startOfDay(BASE_TIME), 1) + 6 * 60 * 60_000;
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
      addDays(startOfDay(BASE_TIME), 2),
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

describe("记忆模式：持久化", () => {
  it("进度写进同一个 quiz_app_state_<hash> 键，刷新后可读回", () => {
    const hash = "memory_persist_hash";
    const session = makeSession(["a", "b"], { hash });
    session.startLearning();
    const answeredId = session.currentQuestion!.id;
    answer(session, true);

    const stored = loadStoredState(hash);
    expect(stored.memory?.progress[answeredId]?.state).toBe("learning");
    expect(stored.memory?.progress[answeredId]?.streak).toBe(1);

    const reloaded = makeSession(["a", "b"], { hash });
    expect(reloaded.progress[answeredId]?.streak).toBe(1);
    expect(reloaded.newCount).toBe(1);
  });

  it("重置进度会清空记忆段但保留设置", () => {
    const hash = "memory_reset_hash";
    const session = makeSession(["a"], { hash });
    session.updateMemorySettings({ roundTarget: 7 });
    session.startLearning();
    answer(session, true);

    session.reset();
    expect(session.progress).toEqual({});
    expect(session.memorySettings.roundTarget).toBe(7);
  });

  it("「时间修改」加一天后，session.now 与到期判断都跟着走", () => {
    const hash = "memory_dev_clock_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: { a: createReviewProgress(BASE_TIME) },
        settings: createDefaultMemorySettings(),
      },
    });

    // 不传 options.now：走生产路径（每次现算 Date.now + 调试偏移）
    const session = new MemorySession(
      makeBank(["a"], hash),
      { flash: () => {}, toast: () => {} },
      globalSettingsStore,
    );
    const before = session.now;
    session.debugAddDay();
    expect(session.debugDayOffset).toBe(1);
    // 加一天之后 now 立刻往后走一天，不需要重建会话
    expect(session.now - before).toBeGreaterThanOrEqual(86_400_000 - 1000);

    // 回到第 0 天：now 退回原处
    session.debugResetDays();
    expect(session.now - before).toBeLessThan(1000);
  });

  it("刷题题库的池子不会被当成「学习轮」（`round` 只在记忆模式里存在）", () => {
    const hash = "quiz_pool_not_a_round_hash";
    // 刷题模式落盘的样子：有活动池，但没有记忆模式的任何字段
    saveState(hash, {
      ...emptyState(),
      activePool: [
        {
          id: "a",
          consecutiveCorrect: 1,
          hasEverMistaken: false,
          hasBeenShown: true,
          lastSelectedRound: 0,
        },
      ],
    });

    // 旧版迁移的判据是 `roundGoal` / `roundPoolIds` / `learningPool`（只有记忆模式会写），
    // 不能拿 `activePool` 当判据——刷题题库也有池子，否则每个刷题题库都会凭空多一个字段
    expect(loadStoredState(hash).memory).toBeUndefined();
  });

  it("学到一半退出：本轮进度与活动池都能续上", () => {
    const hash = "memory_resume_hash";
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const session = makeSession(ids, { hash });
    session.updateBankSettings({ selectionMode: "sequential" });
    session.updateMemorySettings({ roundTarget: 5 });
    session.startLearning();

    // 练会一道卡（它要在本轮里连对 3 次，中间会穿插别的卡）
    const masteredId = session.currentQuestion!.id;
    let guard = 0;
    while (
      session.progress[masteredId]?.state !== "reviewing" &&
      session.run === "learning" &&
      guard++ < 30
    ) {
      answer(session, true);
    }
    expect(session.progress[masteredId].state).toBe("reviewing");
    // 池内随机出题，练会 masteredId 时可能顺带也练会了同池里的其他卡
    const masteredBefore = session.roundMastered;
    expect(masteredBefore).toBeGreaterThanOrEqual(1);

    const poolBefore = session.appState.activePool.map((i) => i.id);
    if (session.run === "learning") {
      expect(poolBefore).toHaveLength(5);
    }

    // 中途退出
    session.exitSession();

    const resumed = makeSession(ids, { hash });
    if (masteredBefore < 5) {
      expect(resumed.roundMastered).toBe(masteredBefore);
      // 池子是运行时投影，不落盘；`startLearning` 会按学习会话的队列重建
      expect(resumed.appState.activePool).toHaveLength(0);

      // 再点「学习新的题目」接着这一轮继续，不重新开始
      resumed.startLearning();
      expect(resumed.run).toBe("learning");
      expect(resumed.roundMastered).toBe(masteredBefore);
    } else {
      // 极端情况下随机抽题刚好凑满整轮 5 道，本轮已结束
      expect(resumed.roundMastered).toBe(0);
      return;
    }
    expect(
      resumed.appState.activePool.map((i) => i.id).sort(),
    ).toEqual([...poolBefore].sort());
  });

  it("学到一半但一道都没掌握就退出：下次接着这一轮继续，不重挑题", () => {
    const hash = "memory_resume_zero_hash";
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const session = makeSession(ids, { hash });
    session.updateBankSettings({ selectionMode: "sequential" });
    session.updateMemorySettings({ roundTarget: 5 });
    session.startLearning();

    // 只答对一次（连对 1 / 3，离学会还远，本轮已掌握 0 道）
    const partialId = session.currentQuestion!.id;
    answer(session, true);
    expect(session.roundMastered).toBe(0);
    expect(session.progress[partialId].streak).toBe(1);

    const poolBefore = session.appState.activePool.map((i) => i.id);
    session.exitSession();

    const resumed = makeSession(ids, { hash });
    expect(resumed.roundMastered).toBe(0);
    expect(resumed.hasOngoingRound).toBe(true);
    expect(resumed.appState.activePool).toHaveLength(0);

    // 续轮：还是那一池题，连对次数也接着数
    resumed.startLearning();
    expect(resumed.run).toBe("learning");
    expect(resumed.roundGoal).toBe(5);
    expect(resumed.appState.activePool.map((i) => i.id).sort()).toEqual(
      [...poolBefore].sort(),
    );
    expect(
      resumed.appState.activePool.find((i) => i.id === partialId)
        ?.consecutiveCorrect,
    ).toBe(1);
    expect(resumed.progress[partialId].streak).toBe(1);
  });

  it("学到一半的卡掉在池子外（旧版半轮被重置）：还能被收回池子接着学", () => {
    const hash = "memory_orphan_hash";
    const ids = ["a", "b", "c", "d", "e", "f"];
    saveState(hash, {
      ...emptyState(),
      activePool: [],
      memory: {
        progress: { a: createLearningProgress(2) },
        settings: createDefaultMemorySettings(),
      },
    });

    const session = makeSession(ids, { hash });
    // 有 learning 进度的卡既不是「未学习」也不能永远学不到，要算成「还有得学」
    expect(session.newCount).toBe(5);
    expect(session.learnableCount).toBe(6);

    // 用「顺序」挑入池，好让断言确定（随机模式下这道孤儿卡可能这一批没被抽中）
    session.updateBankSettings({ selectionMode: "sequential" });
    session.startLearning();
    expect(session.run).toBe("learning");
    const item = session.appState.activePool.find((i) => i.id === "a");
    expect(item).toBeDefined();
    // 连对次数接着之前的 2 次数，不从 0 开始
    expect(item?.consecutiveCorrect).toBe(2);

    // 再答对一次就够 3 次 → 学出来
    let guard = 0;
    while (
      session.progress.a?.state !== "reviewing" &&
      session.run === "learning" &&
      guard++ < 40
    ) {
      answer(session, true);
    }
    expect(session.progress.a.state).toBe("reviewing");
  });

  it("复习留下的到期队列不会被当成学习池（旧版落盘的半轮按「还能学的卡」重开）", () => {
    const hash = "memory_review_queue_hash";
    const ids = ["a", "b", "c", "d", "e"];
    saveState(hash, {
      ...emptyState(),
      // 上一轮学到一半，中途去复习了一趟：
      // activePool 里现在是到期队列，不是学习池
      activePool: [
        {
          id: "a",
          consecutiveCorrect: 0,
          hasEverMistaken: false,
          hasBeenShown: false,
          lastSelectedRound: 0,
        },
        {
          id: "b",
          consecutiveCorrect: 0,
          hasEverMistaken: false,
          hasBeenShown: false,
          lastSelectedRound: 0,
        },
      ],
      // 旧版落盘的那两份计数（迁移时只用来推目标，推不出「哪几道已掌握」）
      roundMastered: 2,
      roundGoal: 5,
      memory: {
        progress: {
          a: createReviewProgress(BASE_TIME),
          b: createReviewProgress(BASE_TIME),
        },
        settings: createDefaultMemorySettings(),
      },
    });

    const session = makeSession(ids, { hash });
    // 池子里那两道已经进入复习中，不属于「还能学」的卡 → 没有可续的一轮
    expect(session.hasOngoingRound).toBe(false);

    session.startLearning();
    expect(session.run).toBe("learning");
    // 到期队列里的卡不进这一轮
    expect(session.appState.activePool.some((i) => i.id === "a")).toBe(false);
    expect(session.appState.activePool.some((i) => i.id === "b")).toBe(false);
    // 新的一轮：目标收敛到「还能学的卡」的数量（c / d / e 三道）
    expect(session.roundGoal).toBe(3);
    expect(session.roundMastered).toBe(0);
  });

  it("学到一半去复习：这一轮原样保住，回来时池子按它重建（含中途刷新）", () => {
    const hash = "memory_pool_stash_hash";
    const ids = ["z", "a", "b", "c", "d", "e", "f", "g", "h"];
    saveState(hash, {
      ...emptyState(),
      memory: {
        // z 今天到期，其余都还没学过
        progress: {
          z: {
            ...createReviewProgress(BASE_TIME),
            nextDue: startOfDay(BASE_TIME),
          },
        },
        settings: createDefaultMemorySettings(),
      },
    });

    const session = makeSession(ids, { hash });
    session.updateBankSettings({ selectionMode: "sequential" });
    session.updateMemorySettings({ roundTarget: 5 });
    session.startLearning();
    // 顺序挑题 → 池子正好是题库里前 5 道没学过的卡（不含 z）
    const poolBefore = session.appState.activePool.map((i) => i.id);
    expect(poolBefore).toEqual(["a", "b", "c", "d", "e"]);
    // 答对一次（一道都没掌握），池子里留下连对进度
    answer(session, true);
    session.exitSession();
    expect(session.appState.activePool.map((i) => i.id)).toEqual(poolBefore);

    // 去复习：activePool 被换成到期队列；学习轮本身（`round`）原样留着
    session.startReview();
    expect(session.appState.activePool.map((i) => i.id)).toEqual(["z"]);
    expect(session.round?.cardIds).toEqual(poolBefore);

    // 复习到一半刷新页面：这一轮还在盘上
    const resumed = makeSession(ids, { hash });
    expect(resumed.round?.cardIds).toEqual(poolBefore);

    // 回来学习 → 池子按 `round` 重建，成员与顺序都和去复习之前一模一样
    resumed.startLearning();
    expect(resumed.run).toBe("learning");
    expect(resumed.appState.activePool.map((i) => i.id)).toEqual(poolBefore);
  });

  it("复习到一半退出：已复习的题当天不再出现，进度条的计数也接着数", () => {
    const hash = "memory_review_resume_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {
          a: createReviewProgress(BASE_TIME, 1),
          b: createReviewProgress(BASE_TIME, 1),
          c: createReviewProgress(BASE_TIME, 1),
        },
        settings: createDefaultMemorySettings(),
      },
    });

    // 「今天」= 次日 06:00（一天从凌晨 5 点开始算，所以 00:01 还算前一天）
    const now = addDays(startOfDay(BASE_TIME), 1) + 6 * 60 * 60_000;
    const session = makeSession(["a", "b", "c"], { hash, now });
    session.startReview();
    expect(session.reviewTotal).toBe(3);

    // 只复习一题就退出
    answer(session, true);
    expect(session.reviewDoneCount).toBe(1);
    const doneId = session.reviewedIds[0];
    session.exitSession();

    // 再进来：剩下的 2 题仍在到期列表里，已过的那题不会重复出现；
    // 进度条接着「今天已经复习了 1 / 3」数，而不是从 0 / 2 重来
    const resumed = makeSession(["a", "b", "c"], { hash, now });
    expect(resumed.dueCount).toBe(2);
    resumed.startReview();
    expect(resumed.reviewTotal).toBe(3);
    expect(resumed.reviewDoneCount).toBe(1);
    expect(resumed.reviewedIds).toEqual([doneId]);
    expect(resumed.appState.activePool.map((i) => i.id)).not.toContain(doneId);
    expect(resumed.currentQuestion).toBeTruthy();

    // 把剩下的做完：进度条正好走满
    let guard = 0;
    while (resumed.run === "reviewing" && resumed.currentQuestion) {
      expect(guard++).toBeLessThan(10);
      answer(resumed, true);
    }
    expect(resumed.reviewDoneCount).toBe(3);
  });

  it("收尾的「共复习 N 道」报今天的总数，不是本次进入后的数量", () => {
    const hash = "memory_review_toast_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {
          a: createReviewProgress(BASE_TIME, 1),
          b: createReviewProgress(BASE_TIME, 1),
          c: createReviewProgress(BASE_TIME, 1),
        },
        settings: createDefaultMemorySettings(),
      },
    });

    const now = addDays(startOfDay(BASE_TIME), 1) + 6 * 60 * 60_000;
    const toasts: { title: string; description?: string }[] = [];
    const toast = (title: string, description?: string) =>
      toasts.push({ title, description });

    // 只复习一题就退出（模拟当天刷新 / 离开）
    const first = makeSession(["a", "b", "c"], { hash, now, toast });
    first.startReview();
    answer(first, true);
    first.exitSession();

    // 再进来把剩下的做完：本次只过了 2 道，但今天是 3 道
    const resumed = makeSession(["a", "b", "c"], { hash, now, toast });
    resumed.startReview();
    let guard = 0;
    while (resumed.run === "reviewing" && resumed.currentQuestion) {
      expect(guard++).toBeLessThan(10);
      answer(resumed, true);
    }

    const finish = toasts.find((t) => t.title === "本轮复习完成");
    expect(
      finish?.description,
      "收尾要跟进度条同一个数（今天 3 道），不是本次进入后过的 2 道",
    ).toBe("共复习 3 道卡片。");
  });

  it("重置进度会把调试用的时间偏移一起清零", () => {
    const hash = "memory_reset_clock_hash";
    const session = makeSession(["a"], { hash });
    session.debugAddDay();
    session.debugAddDay();
    expect(session.debugDayOffset).toBe(2);

    session.reset();
    expect(session.debugDayOffset).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 6. 本轮状态：计数归零、答错后的连对要求、落盘时机
// ---------------------------------------------------------------------------

describe("记忆模式：本轮计数与重置 / 导入", () => {
  it("重置进度会把本轮计数一起清零（否则下一轮会带着旧计数提前结束）", () => {
    const hash = "memory_reset_round_hash";
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const session = makeSession(ids, { hash });
    session.updateBankSettings({ selectionMode: "sequential" });
    session.updateMemorySettings({ roundTarget: 5 });
    session.startLearning();

    // 先在本轮里掌握一道
    let guard = 0;
    while (
      session.roundMastered < 1 &&
      session.run === "learning" &&
      guard++ < 40
    ) {
      answer(session, true);
    }
    expect(session.roundMastered).toBe(1);
    expect(session.roundGoal).toBe(5);
    expect(
      loadStoredState(hash).memory?.sessions?.learning?.round.masteredIds,
    ).toHaveLength(1);

    session.reset();

    // 内存与盘上的本轮计数都要归零
    expect(session.roundMastered).toBe(0);
    expect(session.roundGoal).toBe(0);
    expect(loadStoredState(hash).memory?.sessions?.learning).toBeUndefined();

    // 新的一轮从 0 开始，进度条不会显示上一次的 1/5
    session.startLearning();
    expect(session.run).toBe("learning");
    expect(session.roundMastered).toBe(0);
    expect(session.roundGoal).toBe(5);
    expect(session.roundCompletedCount).toBe(0);
  });

  it("导入进度后本轮计数归零（备份里不带「本轮」状态）", async () => {
    const hash = "memory_import_round_hash";
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"];

    // 造一份备份：a 已经进入复习中
    clipboard.text = await exportProgress(
      {
        ...emptyState(),
        memory: {
          progress: { a: createReviewProgress(BASE_TIME) },
          settings: createDefaultMemorySettings(),
        },
      },
      hash,
      ids.map(mq),
    );

    const session = makeSession(ids, { hash });
    session.updateBankSettings({ selectionMode: "sequential" });
    session.updateMemorySettings({ roundTarget: 5 });
    session.startLearning();
    let guard = 0;
    while (
      session.roundMastered < 1 &&
      session.run === "learning" &&
      guard++ < 40
    ) {
      answer(session, true);
    }
    expect(session.roundMastered).toBe(1);

    // 导入是两步：startImport 只负责读剪贴板并挂起确认，commitImport 才落盘
    await session.startImport();
    expect(session.importConfirmText).not.toBeNull();
    await session.commitImport();

    expect(session.progress.a?.state).toBe("reviewing");
    expect(session.roundMastered).toBe(0);
    expect(session.roundGoal).toBe(0);
    expect(loadStoredState(hash).memory?.sessions).toBeUndefined();

    // 再开一轮也是从 0 开始
    session.startLearning();
    expect(session.roundMastered).toBe(0);
    expect(session.roundGoal).toBe(5);
  });
});

describe("记忆模式：答错后的「重新连对」跨会话", () => {
  /** 「今天」= BASE_TIME 的次日 06:00（一天从凌晨 5 点开始算） */
  const dayAfterBase = addDays(startOfDay(BASE_TIME), 1) + 6 * 60 * 60_000;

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
      addDays(startOfDay(BASE_TIME), 2),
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
      addDays(startOfDay(BASE_TIME), 2),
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
    const nextDay = addDays(startOfDay(BASE_TIME), 2) + 6 * 60 * 60_000;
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
  const dayAfterBase = addDays(startOfDay(BASE_TIME), 1) + 6 * 60 * 60_000;
  /** 再下一天 */
  const twoDaysAfterBase = addDays(startOfDay(BASE_TIME), 2) + 6 * 60 * 60_000;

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
    const today = startOfDay(dayAfterBase);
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
    const today = startOfDay(dayAfterBase);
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
    const today = startOfDay(dayAfterBase);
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

describe("记忆模式：本轮收尾", () => {
  it("题库比本轮目标少：目标收敛到实际可学数，学完就是学完（不再 2 / 5 提前收尾）", () => {
    const hash = "memory_exhausted_round_hash";
    const toasts: { title: string; variant?: string }[] = [];
    const session = makeSession(["a", "b"], {
      hash,
      toast: (title, _description, variant) => toasts.push({ title, variant }),
    });
    session.updateMemorySettings({ roundTarget: 5 });
    session.startLearning();

    // 开轮时目标就收敛了：这一批只有 2 道，进度条是 0 / 2，不是 0 / 5
    expect(session.roundGoal).toBe(2);
    expect(session.roundCompletedCount).toBe(0);

    let guard = 0;
    while (
      session.run === "learning" &&
      session.currentQuestion &&
      guard++ < 40
    ) {
      answer(session, true);
    }

    // 两道都学会了 = 这一轮真的学完了（以前会顶着 5 的目标报「2 / 5」）
    expect(session.run).toBe("idle");
    expect(session.round).toBeNull();
    expect(session.newCount).toBe(0);
    // 首页靠它把「学习」按钮降一档颜色（今天学过一轮了），并且要落盘
    expect(session.learnedToday).toBe(true);
    expect(loadStoredState(hash).memory?.learnedDay).toBe(dayKeyOf(BASE_TIME));

    const finish = toasts.find((t) => t.title === "本轮学习完成");
    expect(finish?.variant).toBe("success");
    expect(toasts.some((t) => t.title === "这一轮学完了")).toBe(false);
  });

  it("学满本轮目标：仍然是成功提示", () => {
    const hash = "memory_goal_round_hash";
    const toasts: { title: string; variant?: string }[] = [];
    const session = makeSession(["a", "b", "c", "d", "e"], {
      hash,
      toast: (title, _description, variant) => toasts.push({ title, variant }),
    });
    session.updateMemorySettings({ roundTarget: 2 });
    session.startLearning();

    let guard = 0;
    while (
      session.run === "learning" &&
      session.currentQuestion &&
      guard++ < 40
    ) {
      answer(session, true);
    }

    expect(session.newCount).toBeGreaterThan(0);
    const finish = toasts.find((t) => t.title === "本轮学习完成");
    expect(finish?.variant).toBe("success");
    expect(toasts.some((t) => t.title === "这一轮学完了")).toBe(false);
  });
});

describe("记忆模式：已掌握卡的不变量", () => {
  it("走完阈值：level / streak / nextDue 一起清零", () => {
    const progress = advanceReview(
      { ...createReviewProgress(BASE_TIME), level: 5, stability: 45 },
      90,
      addDays(BASE_TIME, 45),
    );
    expect(progress.state).toBe("mastered");
    expect(progress.level).toBe(0);
    expect(progress.streak).toBe(0);
    expect(progress.nextDue).toBe(0);
    expect(progress.stability).toBeUndefined();
  });

  it("净化把已掌握卡残留的 level / nextDue 也清掉", () => {
    expect(
      normalizeMemoryProgress({
        state: "mastered",
        level: 7,
        streak: 2,
        nextDue: 123,
        lapses: 4,
      }),
    ).toEqual({ state: "mastered", level: 0, streak: 0, nextDue: 0, lapses: 4, rev: 0 });
  });

  it("离谱的 nextDue（超出 Date 上界）会被净化掉，避免「NaN 天后复习」", () => {
    expect(
      normalizeMemoryProgress({
        state: "reviewing",
        level: 2,
        streak: 0,
        nextDue: 1e30,
        lapses: 0,
      })?.nextDue,
    ).toBe(0);
  });
});

describe("记忆模式：masteredIds 与 progress 同步", () => {
  const mastered = {
    state: "mastered" as const,
    level: 0,
    streak: 0,
    nextDue: 0,
    lapses: 3,
  };

  it("载入时就同步（老数据里 masteredIds 可能是空的）", () => {
    const hash = "memory_mastered_sync_load_hash";
    saveState(hash, {
      ...emptyState(),
      masteredIds: [],
      memory: {
        progress: { a: mastered, b: createReviewProgress(BASE_TIME) },
        settings: createDefaultMemorySettings(),
      },
    });

    const session = makeSession(["a", "b"], { hash });
    expect(session.masteredCount).toBe(1);
    expect(session.appState.masteredIds).toEqual(["a"]);
  });

  it("导入进度后同步，并落盘（导出文件名数它）", async () => {
    const hash = "memory_mastered_sync_import_hash";
    const ids = ["a", "b"];
    clipboard.text = await exportProgress(
      {
        ...emptyState(),
        memory: {
          progress: { a: mastered, b: createReviewProgress(BASE_TIME) },
          settings: createDefaultMemorySettings(),
        },
      },
      hash,
      ids.map(mq),
    );

    const session = makeSession(ids, { hash });
    expect(session.masteredCount).toBe(0);

    // 导入是两步：startImport 只负责读剪贴板并挂起确认，commitImport 才落盘
    await session.startImport();
    expect(session.importConfirmText).not.toBeNull();
    await session.commitImport();

    expect(session.masteredCount).toBe(1);
    expect(session.appState.masteredIds).toEqual(["a"]);
    expect(loadStoredState(hash).masteredIds).toEqual(["a"]);
  });
});

describe("记忆模式：进度变更的落盘时机", () => {
  it("复习答对后「下一题」即落盘：刷新不会退回上一级", () => {
    const hash = "memory_advance_persist_hash";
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

    const now = addDays(startOfDay(BASE_TIME), 1) + 6 * 60 * 60_000;
    const session = makeSession(["a", "b"], { hash, now });
    session.startReview();
    const answeredId = session.currentQuestion!.id;

    session.selectedAnswers = [1];
    session.submit();
    flushSync();
    // 这里刻意不用 answer()：要断言的就是 advanceQuestionFlow 之后、
    // 还没发生下一次 submit 时盘上的状态。池子里还有另一道，所以本轮不会
    // 结束（结束时的 save 会掩盖这个问题）
    session.advanceQuestionFlow();
    flushSync();
    expect(session.run).toBe("reviewing");

    const stored = loadStoredState(hash);
    expect(stored.memory?.progress[answeredId].level).toBe(2);
    expect(stored.memory?.progress[answeredId].nextDue).toBeGreaterThan(
      addDays(startOfDay(BASE_TIME), 2),
    );
  });

  it("学习轮掌握一道后立即落盘本轮计数", () => {
    const hash = "memory_learning_persist_hash";
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const session = makeSession(ids, { hash });
    session.updateBankSettings({ selectionMode: "sequential" });
    session.updateMemorySettings({ roundTarget: 5 });
    session.startLearning();

    let guard = 0;
    while (
      session.roundMastered < 1 &&
      session.run === "learning" &&
      guard++ < 40
    ) {
      answer(session, true);
    }

    expect(session.roundMastered).toBe(1);
    expect(
      loadStoredState(hash).memory?.sessions?.learning?.round.masteredIds,
    ).toHaveLength(1);
    // 池子是运行时投影，不落盘
    expect(loadStoredState(hash).activePool).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 7. 净化
// ---------------------------------------------------------------------------

describe("记忆模式：净化", () => {
  it("合法进度能往返，非法结构被拒绝", () => {
    const raw = {
      state: "reviewing" as const,
      level: 3,
      streak: 0,
      nextDue: 123,
      lapses: 2,
    };
    // 净化会补上 rev：老数据没有戳 → 0，而且之后必须原样带回来（同步要用）
    expect(normalizeMemoryProgress(raw)).toEqual({ ...raw, rev: 0 });
    expect(normalizeMemoryProgress({ ...raw, rev: 12345 })).toEqual({ ...raw, rev: 12345 });
    expect(normalizeMemoryProgress(null)).toBeNull();
    expect(
      normalizeMemoryProgress({ state: "learning", streak: 2, nextDue: 999 }),
    ).toEqual({ state: "learning", level: 0, streak: 2, nextDue: 0, lapses: 0, rev: 0 });
  });

  it("设置净化把越界值钳到边界，并无损迁移旧版 graduateLevel", () => {
    expect(sanitizeMemorySettings({ graduateReviews: 1 })).toMatchObject({
      graduateReviews: 2,
    });
    expect(sanitizeMemorySettings({ graduateReviews: 99 })).toMatchObject({
      graduateReviews: 7,
    });
    expect(sanitizeMemorySettings({ targetRetention: 0.5 })).toMatchObject({
      targetRetention: 0.8,
    });
    expect(sanitizeMemorySettings({ targetRetention: 0.99 })).toMatchObject({
      targetRetention: 0.95,
    });
    // 旧版 graduateLevel 无损迁移（7 → 4 次，6 → 3 次）
    expect(sanitizeMemorySettings({ graduateLevel: 6 })).toMatchObject({
      graduateReviews: 3,
      targetRetention: 0.9,
    });
    expect(sanitizeMemorySettings({ graduateLevel: 7 })).toMatchObject({
      graduateReviews: 4,
      targetRetention: 0.9,
    });
    expect(graduateDaysForSettings(4, 0.9)).toBeGreaterThan(90);
    expect(sanitizeMemorySettings(undefined)).toEqual(
      createDefaultMemorySettings(),
    );
  });
});

// 保证 MemoryProgressMap 类型被用到（避免 lint 报未使用）
export type _MemoryProgressMap = MemoryProgressMap;

describe("记忆模式：今天是否学过一轮（首页学习按钮的配色依据）", () => {
  it("学完一轮 → learnedToday 为真并落盘；中途退出不算", () => {
    const hash = "memory_learned_day_hash";
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const session = makeSession(ids, { hash });
    session.updateBankSettings({ selectionMode: "sequential" });
    session.updateMemorySettings({ roundTarget: 2 });
    session.startLearning();

    // 学到一半退出：这一轮还没学完，按钮不该降色
    answer(session, true);
    session.exitSession();
    expect(session.learnedToday).toBe(false);
    expect(loadStoredState(hash).memory?.learnedDay).toBeUndefined();

    // 学满这一轮（roundTarget = 2）
    session.startLearning();
    let guard = 0;
    while (
      session.run === "learning" &&
      session.currentQuestion &&
      guard++ < 40
    ) {
      answer(session, true);
    }
    expect(session.roundMastered).toBe(0);
    expect(session.newCount).toBeGreaterThan(0);

    expect(session.learnedToday).toBe(true);
    expect(loadStoredState(hash).memory?.learnedDay).toBe(dayKeyOf(BASE_TIME));
  });

  it("昨天的学习日不算今天（跨过凌晨 5 点自然失效）", () => {
    const hash = "memory_learned_day_stale_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {},
        settings: createDefaultMemorySettings(),
        learnedDay: addDayKeys(dayKeyOf(BASE_TIME), -1),
      },
    });

    const session = makeSession(["a", "b"], { hash });
    expect(session.learnedToday).toBe(false);
  });

  it("改设置 / 复习答对都不会把 learnedDay 抹掉", () => {
    const hash = "memory_learned_day_keep_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        // 今天到期，方便验证「复习一遍也不会把 learnedDay 抹掉」
        progress: {
          a: { ...createReviewProgress(BASE_TIME), nextDue: startOfDay(BASE_TIME) },
        },
        settings: createDefaultMemorySettings(),
        learnedDay: dayKeyOf(BASE_TIME),
      },
    });

    const session = makeSession(["a", "b"], { hash });
    expect(session.learnedToday).toBe(true);

    session.updateMemorySettings({ roundTarget: 7 });
    session.updateBankSettings({ correctStreakToMaster: 4 });
    expect(session.learnedToday).toBe(true);

    session.startReview();
    answer(session, true);
    expect(session.learnedToday).toBe(true);
    expect(loadStoredState(hash).memory?.learnedDay).toBe(dayKeyOf(BASE_TIME));
  });
});

// ---------------------------------------------------------------------------
// 7. 「模糊」：轮内连对不变、复习阶梯退一级
// ---------------------------------------------------------------------------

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
      lastReview: addDays(startOfDay(BASE_TIME), -8),
      nextDue: startOfDay(BASE_TIME),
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
    expect(session.progress.a.nextDue).toBeGreaterThan(startOfDay(BASE_TIME));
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
      lastReview: addDays(startOfDay(BASE_TIME), -1),
      nextDue: startOfDay(BASE_TIME),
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
    expect(session.progress.a.nextDue).toBeGreaterThan(startOfDay(BASE_TIME));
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
            lastReview: addDays(startOfDay(BASE_TIME), -8),
            nextDue: startOfDay(BASE_TIME),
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
      lastReview: addDays(startOfDay(BASE_TIME), -14),
      nextDue: startOfDay(BASE_TIME),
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
      lastReview: addDays(startOfDay(BASE_TIME), -14),
      nextDue: startOfDay(BASE_TIME),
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
          a: { ...createReviewProgress(BASE_TIME), nextDue: startOfDay(BASE_TIME) },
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

  it("答案页降级：知道 → 模糊 → 记错了，一步到位不叠加", () => {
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
    session.markAsFuzzy();
    flushSync();
    expect(session.answerKind).toBe("fuzzy");
    expect(session.isCorrect).toBe(true);
    expect(session.progress.a.streak).toBe(0);
    expect(session.progress.a.lapses).toBe(0);

    // 再改判成记错了：只剩忘记的效果
    session.markAsWrong();
    flushSync();
    expect(session.answerKind).toBe("forget");
    expect(session.isCorrect).toBe(false);
    expect(session.progress.a.streak).toBe(0);
    expect(session.progress.a.lapses).toBe(1);
  });

  it("答案页降级：刚毕业的这道改判成模糊后要回到活动池（毕业被撤销）", () => {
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
    session.markAsFuzzy();
    flushSync();
    expect(session.progress[id].state).toBe("learning");
    expect(session.progress[id].streak).toBe(2);
    expect(session.appState.activePool.some((i) => i.id === id)).toBe(true);
  });

  it("答案页降级：答「模糊」后不能再改判成模糊，但能记错了", () => {
    const session = makeSession(["a"]);
    session.startLearning();

    session.selectedAnswers = [MEMORY_ANSWER_CODE.fuzzy];
    session.submit();
    flushSync();
    expect(session.answerKind).toBe("fuzzy");

    session.markAsFuzzy();
    flushSync();
    expect(session.answerKind).toBe("fuzzy");

    session.markAsWrong();
    flushSync();
    expect(session.answerKind).toBe("forget");
    expect(session.progress.a.lapses).toBe(1);
  });
});

describe("记忆模式：复习流模糊回退", () => {
  it("复习流：模糊保留已有轮内连对；答案页「知道 → 模糊」回退多算的连对", () => {
    const hash = "memory_review_fuzzy_rewind_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {
          a: { ...createReviewProgress(BASE_TIME), level: 3, nextDue: startOfDay(BASE_TIME) },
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

    session.markAsFuzzy();
    flushSync();
    expect(session.reviewStreak).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 总览里的「标熟」与答题区的「结束本轮」：两个都在总览 / 容器那边触发，
// 但状态变迁全在会话层，所以在这里钉住不变量
// ---------------------------------------------------------------------------

/** 今天到期的一张复习卡（`createReviewProgress` 排的是明天，用不了） */
function dueCard(): MemoryProgressMap[string] {
  return { ...createReviewProgress(BASE_TIME), nextDue: startOfDay(BASE_TIME) };
}

describe("记忆模式：总览里「标熟」", () => {
  it("把学习中 / 复习中的卡直接标成已掌握：阶梯清零、lapses 保留、落盘", () => {
    const hash = "memory_master_question_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {
          a: createLearningProgress(2, 5),
          b: createReviewProgress(BASE_TIME),
        },
        settings: createDefaultMemorySettings(),
      },
    });
    const session = makeSession(["a", "b"], { hash });

    session.masterQuestion("a");

    // 与 advanceReview 走完阶梯的终态同形：level / streak / nextDue 一起清零
    expect(session.progress.a).toMatchObject({
      state: "mastered",
      level: 0,
      streak: 0,
      nextDue: 0,
      lapses: 5,
    });
    // 「标熟」也是一次改动，同样要盖修订戳（否则它同步不出去）
    expect(session.progress.a.rev ?? 0).toBeGreaterThan(0);
    expect(session.masteredCount).toBe(1);
    // masteredIds 是 progress 的投影，标熟后必须跟着同步（导出文件名会数它）
    expect(session.appState.masteredIds).toEqual(["a"]);
    // 落盘：刷新之后仍然是已掌握
    expect(loadStoredState(hash).memory?.progress.a.state).toBe("mastered");
    expect(loadStoredState(hash).masteredIds).toEqual(["a"]);
    // 已掌握是终态：两张卡里一张毕业、剩下那张还在复习
    expect(session.reviewingCount).toBe(1);
    expect(session.learningCount).toBe(0);
  });

  it("标熟的正好是当前这一题：它离开本轮队列，自动出下一题", () => {
    const hash = "memory_master_current_hash";
    const session = makeSession(["a", "b"], { hash });
    session.updateBankSettings({ selectionMode: "sequential" });
    session.startLearning();

    const first = session.currentQuestion!.id;
    const other = first === "a" ? "b" : "a";
    expect(session.appState.activePool.map((item) => item.id).sort()).toEqual([
      "a",
      "b",
    ]);

    session.masterQuestion(first);

    // 当前这一题不该留在屏幕上，也不该再留在活动池里
    expect(session.currentQuestion?.id).toBe(other);
    expect(session.appState.activePool.map((item) => item.id)).toEqual([other]);
    expect(session.run, "标熟当前题不等于结束本轮").toBe("learning");
  });

  it("复习轮里标熟：算作「今日已复习」，进度条的分母不悬着", () => {
    const hash = "memory_master_review_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {
          a: { ...dueCard(), level: 2 },
          b: { ...dueCard(), level: 2 },
        },
        settings: createDefaultMemorySettings(),
      },
    });
    const session = makeSession(["a", "b"], { hash });
    session.startReview();
    expect(session.reviewTotal).toBe(2);

    session.masterQuestion("a");

    // 分母还是 2（这一轮本来要复习两道），已复习里补上被标熟的那一道
    expect(session.reviewTotal).toBe(2);
    expect(session.reviewDoneCount).toBe(1);
    expect(session.appState.activePool.map((item) => item.id)).toEqual(["b"]);
  });

  it("已掌握的卡再标一次是空操作；题库里没有的 id 也不动状态", () => {
    const hash = "memory_master_noop_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: { a: createReviewProgress(BASE_TIME) },
        settings: createDefaultMemorySettings(),
      },
    });
    const session = makeSession(["a"], { hash });
    const before = session.appState;

    session.masterQuestion("a");
    const afterFirst = session.appState;
    session.masterQuestion("a");
    session.masterQuestion("nope");

    expect(afterFirst).toBe(session.appState);
    expect(session.appState).not.toBe(before);
    expect(session.appState.masteredIds).toEqual(["a"]);
  });

  it("「答错后重新连对」的待办跟着一起清掉（它已经毕业了）", () => {
    const hash = "memory_master_retry_hash";
    const dayAfterBase = addDays(startOfDay(BASE_TIME), 1) + 6 * 60 * 60_000;
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: { a: createReviewProgress(BASE_TIME) },
        settings: createDefaultMemorySettings(),
        sessions: {
          review: createReviewSession({
            day: dayKeyOf(dayAfterBase),
            queue: ["a"],
            targets: { a: 3 },
            failed: ["a"],
          }),
        },
      },
    });
    const session = makeSession(["a"], { hash, now: dayAfterBase });
    expect(session.pendingRetryCount).toBe(1);

    session.masterQuestion("a");

    expect(session.pendingRetryCount).toBe(0);
    expect(
      loadStoredState(hash).memory?.sessions?.review?.targets,
    ).toEqual({});
  });

  it("首页暂停（idle）时通过标熟凑满学习轮：静默收尾，记 learnedDay 并清掉 learning 会话", () => {
    const hash = "memory_master_paused_round_hash";
    const session = makeSession(["a", "b"], { hash });
    session.updateBankSettings({ selectionMode: "sequential" });
    session.updateMemorySettings({ roundTarget: 2 });
    session.startLearning();

    // 至少提交一次自评，确保 exitSession 会保留本轮（不被 dropUntouchedRound 清掉）
    session.pick("know");
    session.advanceQuestionFlow();
    session.exitSession();
    expect(session.run).toBe("idle");
    expect(session.round).not.toBeNull();
    expect(loadStoredState(hash).memory?.sessions?.learning).toBeDefined();

    // 在首页总览标熟本轮所有剩余卡片
    session.masterQuestion("a");
    session.masterQuestion("b");

    expect(session.round).toBeNull();
    expect(session.run).toBe("idle");
    expect(session.appState.activePool).toEqual([]);
    const saved = loadStoredState(hash).memory;
    expect(saved?.sessions?.learning).toBeUndefined();
    expect(saved?.learnedDay).toBe(dayKeyOf(BASE_TIME));
  });

  it("unmasterQuestion 将已掌握卡片重置为未学习并从 masteredIds 移除", () => {
    const hash = "memory_unmaster_single_hash";
    const session = makeSession(["a", "b"], { hash });
    session.masterQuestion("a");
    expect(session.progress["a"]?.state).toBe("mastered");
    expect(session.appState.masteredIds).toEqual(["a"]);

    session.unmasterQuestion("a");
    expect(session.progress["a"]).toBeUndefined();
    expect(session.appState.masteredIds).toEqual([]);
    expect(loadStoredState(hash).memory?.progress["a"]).toBeUndefined();
    expect(session.newCount).toBe(2);
  });

  it("masterQuestions / unmasterQuestions 批量掌握与批量重学", () => {
    const hash = "memory_batch_master_unmaster_hash";
    const session = makeSession(["a", "b", "c"], { hash });

    session.masterQuestions(["a", "b"]);
    expect(session.progress["a"]?.state).toBe("mastered");
    expect(session.progress["b"]?.state).toBe("mastered");
    expect(session.progress["c"]).toBeUndefined();
    expect(session.appState.masteredIds.sort()).toEqual(["a", "b"]);

    session.unmasterQuestions(["a", "b"]);
    expect(session.progress["a"]).toBeUndefined();
    expect(session.progress["b"]).toBeUndefined();
    expect(session.appState.masteredIds).toEqual([]);
  });
});

describe("记忆模式：结束本轮（本轮作废并退出到首页）", () => {
  it("学习轮：本轮作废、回首页，计数与轮内连对一起清零并落盘", () => {
    const hash = "memory_end_round_hash";
    const ids = ["a", "b", "c", "d", "e", "f", "g"];
    const session = makeSession(ids, { hash });
    session.updateBankSettings({ selectionMode: "sequential" });
    session.updateMemorySettings({ roundTarget: 5 });
    session.startLearning();

    // 在本轮里答对一次：轮内连对 1，但这张卡还没学会（N = 3）
    const answeredId = session.currentQuestion!.id;
    answer(session, true);
    expect(session.progress[answeredId]?.streak).toBe(1);
    expect(session.appState.activePool).toHaveLength(5);
    expect(session.roundGoal).toBe(5);

    session.endRound();

    // 和「退出本轮」一样回首页（不是留在答题区里重开一轮）
    expect(session.run).toBe("idle");
    expect(session.currentQuestion).toBeNull();
    expect(session.roundMastered).toBe(0);
    expect(session.roundGoal).toBe(0);
    // 池子与轮内连对一起作废：下次点「学习新的题目」是**新的一轮**
    expect(session.appState.activePool).toEqual([]);
    expect(session.hasOngoingRound).toBe(false);
    // 「学到一半」也一起作废：这张卡回到「未学习」（热力图 / 总览都按它显示）
    expect(session.progress[answeredId]).toBeUndefined();
    expect(memoryStatusLabel(session.progress[answeredId])).toBe("未学习");
    // 没学完的一轮不算「今天学过一轮」，首页学习入口该保持高亮
    expect(session.learnedToday).toBe(false);
    // 落盘
    expect(loadStoredState(hash).round).toBeUndefined();
    expect(loadStoredState(hash).activePool).toEqual([]);
    expect(loadStoredState(hash).memory?.progress).toEqual({});
  });

  it("只退「学到一半」：这一轮学出来的卡仍然在复习里（已掌握的不受影响）", () => {
    const hash = "memory_end_round_keep_reviewing_hash";
    const ids = ["a", "b", "c", "d"];
    const session = makeSession(ids, { hash });
    session.updateBankSettings({ selectionMode: "sequential" });
    session.updateMemorySettings({ roundTarget: 2 });
    session.startLearning();

    // 学出来一道（连对 3 次）
    let guard = 0;
    while (session.roundMastered === 0 && session.run === "learning") {
      expect(guard++).toBeLessThan(40);
      answer(session, true);
    }
    const reviewingIds = Object.entries(session.progress)
      .filter(([, item]) => item.state === "reviewing")
      .map(([id]) => id);
    const learningIds = Object.entries(session.progress)
      .filter(([, item]) => item.state === "learning")
      .map(([id]) => id);
    expect(reviewingIds).toHaveLength(1);
    expect(learningIds.length).toBeGreaterThan(0);

    session.endRound();

    // 学出来的那道还是「复习中」——结束本轮只作废「学到一半」
    expect(session.progress[reviewingIds[0]]?.state).toBe("reviewing");
    expect(session.reviewingCount).toBe(1);
    for (const id of learningIds) {
      expect(session.progress[id]).toBeUndefined();
      expect(memoryStatusLabel(session.progress[id])).toBe("未学习");
    }
  });

  it("下次点「学习新的题目」重新挑一批卡（不是接着上一轮）", () => {
    const hash = "memory_end_round_next_hash";
    const ids = ["a", "b", "c", "d", "e", "f"];
    const session = makeSession(ids, { hash });
    session.updateBankSettings({ selectionMode: "sequential" });
    session.updateMemorySettings({ roundTarget: 5 });
    session.startLearning();

    const answeredId = session.currentQuestion!.id;
    answer(session, true);
    session.endRound();
    session.startLearning();

    expect(session.run).toBe("learning");
    expect(session.roundGoal).toBe(5);
    expect(session.roundCompletedCount).toBe(0);
    expect(session.appState.activePool).toHaveLength(5);
    // 上一轮那张卡整条进度都不作数（退回「未学习」），池子里的条目也从 0 开始
    expect(session.progress[answeredId]).toBeUndefined();
    expect(
      session.appState.activePool.every(
        (item) => item.consecutiveCorrect === 0,
      ),
    ).toBe(true);
  });

  /**
   * 用户报的那条（「设 5 题，学两题后结束本轮，下次学到第三题就突然结束」）：
   *
   * 根因是「本轮目标」与「这一轮实际能学几道」是两个数，没人对账——目标还是
   * 设置里的 5，而题库只剩 4 道可学，池子一空本轮就收尾，进度条停在 4 / 5。
   *
   * 现在目标在开轮时收敛（`createMemoryRound`），这一条钉住两件事：
   *   1. 新一轮的目标 = 还能学几道（4），不是设置里的 5；
   *   2. 学到第 3 道时**仍然在学**（不会提前收尾），一路学到目标为止。
   */
  it("结束本轮之后开新一轮：目标跟着「还能学几道」收敛，不会学到一半突然结束", () => {
    const hash = "memory_end_round_goal_hash";
    const ids = ["a", "b", "c", "d", "e", "f"];
    const session = makeSession(ids, { hash });
    session.updateBankSettings({ selectionMode: "sequential" });
    session.updateMemorySettings({ roundTarget: 5 });
    session.startLearning();

    // 学满 2 道（每道要连对 3 次）→ 题库只剩 4 道还能学
    let guard = 0;
    while (session.roundMastered < 2 && session.run === "learning") {
      expect(guard++).toBeLessThan(60);
      answer(session, true);
    }
    expect(session.roundMastered).toBe(2);

    session.endRound();
    session.startLearning();

    // 目标收敛到 4（不是 5）：这一轮真的能做到的只有 4 道
    expect(session.learnableCount).toBe(4);
    expect(session.roundGoal).toBe(4);
    expect(session.appState.activePool).toHaveLength(4);

    // 学到第 3 道时还在学 —— 这是用户看到「突然结束」的那一刻
    guard = 0;
    while (session.roundMastered < 3 && session.run === "learning") {
      expect(guard++).toBeLessThan(60);
      answer(session, true);
    }
    expect(session.roundMastered).toBe(3);
    expect(session.run, "学到第 3 道不该收尾").toBe("learning");

    // 一路学到目标：4 / 4 正常收尾（不是 3 / 5 那种半截）
    guard = 0;
    while (session.run === "learning") {
      expect(guard++).toBeLessThan(60);
      answer(session, true);
    }
    expect(session.run).toBe("idle");
    expect(session.round).toBeNull();
  });

  it("「退出本轮」与「结束本轮」都回首页，区别只在轮次留不留", () => {
    const hash = "memory_exit_vs_end_hash";
    const ids = ["a", "b", "c", "d", "e", "f"];
    const session = makeSession(ids, { hash });
    session.updateBankSettings({ selectionMode: "sequential" });
    session.updateMemorySettings({ roundTarget: 5 });
    session.startLearning();

    const answeredId = session.currentQuestion!.id;
    answer(session, true);
    const poolBefore = session.appState.activePool.map((item) => item.id);

    session.exitSession();
    expect(session.run).toBe("idle");
    // 退出只是回首页：池子与轮内连对都留着，下次接着这一轮
    expect(session.appState.activePool.map((item) => item.id)).toEqual(
      poolBefore,
    );
    expect(session.progress[answeredId]?.streak).toBe(1);
    expect(session.hasOngoingRound).toBe(true);

    session.startLearning();
    expect(session.appState.activePool.map((item) => item.id)).toEqual(
      poolBefore,
    );

    session.endRound();
    expect(session.run).toBe("idle");
    expect(session.appState.activePool).toEqual([]);
    expect(session.hasOngoingRound).toBe(false);
  });

  it("复习轮没有「结束」：调用它什么都不做（复习队列不是「一轮」）", () => {
    const hash = "memory_end_round_review_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {
          a: { ...dueCard(), level: 2 },
          b: { ...dueCard(), level: 2 },
        },
        settings: createDefaultMemorySettings(),
      },
    });
    const session = makeSession(["a", "b"], { hash });
    session.startReview();
    const before = session.appState;

    session.endRound();

    expect(session.run).toBe("reviewing");
    expect(session.appState).toBe(before);
    expect(session.currentQuestion).not.toBeNull();
  });

  it("没在答题时（首页）是空操作", () => {
    const session = makeSession(["a", "b"], {
      hash: "memory_restart_idle_hash",
    });
    const before = session.appState;

    session.endRound();

    expect(session.run).toBe("idle");
    expect(session.appState).toBe(before);
  });
});

// ---------------------------------------------------------------------------
// 退出时「一道都没答」的一轮不该落盘（存档里没有任何内容，直接删掉）
// ---------------------------------------------------------------------------

describe("记忆模式：一道都没答就退出", () => {
  const stateKey = (hash: string) => `${STORAGE_PREFIX_STATE}${hash}`;

  it("点开学了一道没答就退出：整份存档删掉，首页不留「接着上一轮 0 / N」", () => {
    const hash = "memory_exit_untouched_hash";
    const ids = ["a", "b", "c", "d"];
    const session = makeSession(ids, { hash });

    session.startLearning();
    expect(session.run).toBe("learning");
    // 开轮这一步是落盘的（「这一批是谁、队列顺序」写在会话里）
    expect(
      loadStoredState(hash).memory?.sessions?.learning?.round.cardIds,
    ).toHaveLength(4);

    session.exitSession();

    // 一道都没答 → 这份存档里没有任何内容，连 key 一起删掉
    expect(localStorage.getItem(stateKey(hash))).toBeNull();
    expect(session.round).toBeNull();
    expect(session.hasOngoingRound).toBe(false);
    expect(session.learnedToday).toBe(false);

    // 下次点「学习新的题目」是**新的一轮**，不是续一轮「0 / 4」
    session.startLearning();
    expect(session.run).toBe("learning");
    expect(session.roundGoal).toBe(4);
    expect(session.roundMastered).toBe(0);
  });

  it("答过一次（哪怕「忘记」）再退出：存档留着，这一轮也还在", () => {
    const hash = "memory_exit_touched_hash";
    const ids = ["a", "b"];
    const session = makeSession(ids, { hash });
    session.startLearning();

    // 「忘记」也会写一条 learning 进度（连对 0、答错 1 次）：那是有信息的
    const answeredId = session.currentQuestion!.id;
    answer(session, false);
    session.exitSession();

    expect(localStorage.getItem(stateKey(hash))).not.toBeNull();
    const resumed = makeSession(ids, { hash });
    expect(resumed.hasOngoingRound).toBe(true);
    expect(resumed.progress[answeredId]?.lapses).toBe(1);

    resumed.startLearning();
    expect(resumed.run).toBe("learning");
    expect(resumed.roundGoal).toBe(2);
  });

  it("只改过设置、一道没答：存档留着（设置不能被一次退出带走），空的一轮照样丢掉", () => {
    const hash = "memory_exit_untouched_settings_hash";
    const ids = ["a", "b", "c", "d"];
    const session = makeSession(ids, { hash });
    session.updateMemorySettings({ roundTarget: 2 });
    session.startLearning();
    expect(session.roundGoal).toBe(2);

    session.exitSession();

    const stored = loadStoredState(hash);
    expect(localStorage.getItem(stateKey(hash))).not.toBeNull();
    expect(stored.memory?.settings.roundTarget).toBe(2);
    // 空的那一轮没留下（否则首页会说「接着上一轮 0 / 2」）
    expect(stored.memory?.sessions?.learning).toBeUndefined();
    expect(session.hasOngoingRound).toBe(false);
  });

  it("题库里本来就有别的进度：存档留着，只丢掉这个空的一轮", () => {
    const hash = "memory_exit_untouched_mixed_hash";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: { a: createReviewProgress(BASE_TIME) },
        settings: createDefaultMemorySettings(),
      },
    });

    const session = makeSession(["a", "b", "c"], { hash });
    session.startLearning();
    session.exitSession();

    const resumed = makeSession(["a", "b", "c"], { hash });
    expect(localStorage.getItem(stateKey(hash))).not.toBeNull();
    expect(resumed.progress.a).toBeDefined();
    expect(resumed.hasOngoingRound).toBe(false);
  });

  it("盘上留着「学到一半」（没有进行中的一轮）：开轮会继承连对，但退出照样把空的一轮丢掉", () => {
    const hash = "memory_exit_untouched_legacy_hash";
    const ids = ["a", "b", "c"];
    saveState(hash, {
      ...emptyState(),
      memory: {
        // 旧版本「结束本轮」只把 streak 清零、状态留着；也可能是上一轮学完
        // 一轮留下的「学到一半」（跨轮继承连对）。两种都不是「这一轮动过」
        progress: { a: createLearningProgress(2) },
        settings: createDefaultMemorySettings(),
      },
    });

    const session = makeSession(ids, { hash });
    expect(memoryStatusLabel(session.progress.a)).toBe("学习中");
    expect(session.hasOngoingRound).toBe(false);

    // 开轮：连对接着数（2 / 3），但这一轮自己的账还是 0
    session.startLearning();
    expect(session.round?.answers).toBe(0);
    expect(
      session.appState.activePool.find((i) => i.id === "a")?.consecutiveCorrect,
    ).toBe(2);

    // 一道没答就退出：判据只看这一轮自己的账，不看这批卡有没有进度
    session.exitSession();
    expect(session.hasOngoingRound).toBe(false);
    expect(session.learnableCount).toBe(3);
  });

  it("盘上那一轮是旧代码写下的（没有 `answers`、卡上还挂着「学到一半」）：退出照样丢掉", () => {
    const hash = "memory_exit_legacy_round_hash";
    // 直接写盘模拟旧版本的数据：`round` 里没有 `answers`，`progress` 里有
    // 两张「学到一半」——旧逻辑拿后者当「这一轮动过」，于是永远显示 0 / 2
    localStorage.setItem(
      STORAGE_PREFIX_STATE + hash,
      JSON.stringify({
        ...emptyState(),
        memory: {
          progress: {
            a: createLearningProgress(2),
            b: createLearningProgress(0, 1),
          },
          settings: createDefaultMemorySettings(),
          sessions: {
            learning: {
              id: "legacy-round",
              day: dayKeyOf(BASE_TIME),
              round: { goal: 2, cardIds: ["a", "b"], masteredIds: [] },
              queue: ["a", "b"],
              currentId: "a",
              answered: false,
              rev: 1,
            },
          },
        },
      }),
    );

    const session = makeSession(["a", "b"], { hash });
    expect(session.hasOngoingRound).toBe(true);

    session.startLearning();
    session.exitSession();

    expect(
      session.hasOngoingRound,
      "首页不该再顶着「接着上一轮 · 已掌握 0 / 2」",
    ).toBe(false);
    // 连对属于卡、不属于这一轮的挑题：退出不该把它们抹掉
    expect(session.progress.a?.streak).toBe(2);
    expect(session.progress.b?.lapses).toBe(1);
  });

  it("结束本轮 → 再点学习 → 立刻退出：和结束本轮一个结局（什么都不留）", () => {
    const hash = "memory_exit_after_end_round_hash";
    const ids = ["a", "b", "c"];
    const session = makeSession(ids, { hash });

    session.startLearning();
    answer(session, true);
    session.endRound();
    // 结束本轮之后那张卡就是「未学习」——不是「学习中」
    expect(session.newCount).toBe(3);

    session.startLearning();
    session.exitSession();

    expect(localStorage.getItem(stateKey(hash))).toBeNull();
    expect(session.hasOngoingRound).toBe(false);
    expect(session.newCount).toBe(3);
    expect(session.learnableCount).toBe(3);
  });
});

describe("reloadFromStorage：外部同步/导入立即更新当前轮", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("复习中：远端已做到下一题 → 重读后屏上立刻切到下一题并同步计数", () => {
    const hash = "memory_reload_review_next";
    const today = dayKeyOf(BASE_TIME);
    const dueYesterday = studyDay(BASE_TIME - DAY);
    const dueTomorrow = studyDay(BASE_TIME + DAY);

    // 初始盘上：a、b 两张卡今天到期
    localStorage.setItem(
      STORAGE_PREFIX_STATE + hash,
      JSON.stringify({
        ...emptyState(),
        memory: {
          progress: {
            a: { ...createReviewProgress(BASE_TIME), level: 2, nextDue: dueYesterday, rev: 1 },
            b: { ...createReviewProgress(BASE_TIME), level: 2, nextDue: dueYesterday, rev: 1 },
          },
          settings: createDefaultMemorySettings(),
          sessions: {
            review: createReviewSession({
              day: today,
              queue: ["a", "b"],
              currentId: "a",
              rev: 1,
            }),
          },
        },
      }),
    );

    const session = makeSession(["a", "b"], { hash });
    session.startReview();
    expect(session.run).toBe("reviewing");
    expect(session.currentQuestion?.id).toBe("a");
    expect(session.reviewDoneCount).toBe(0);

    // 模拟远端把 a 复习完并切到 b，落盘后触发 reloadFromStorage
    localStorage.setItem(
      STORAGE_PREFIX_STATE + hash,
      JSON.stringify({
        ...emptyState(),
        memory: {
          progress: {
            a: { ...createReviewProgress(BASE_TIME), nextDue: dueTomorrow, rev: 2 },
            b: { ...createReviewProgress(BASE_TIME), nextDue: dueYesterday, rev: 1 },
          },
          settings: createDefaultMemorySettings(),
          sessions: {
            review: createReviewSession({
              day: today,
              queue: ["b"],
              currentId: "b",
              doneIds: ["a"],
              touchedIds: ["a"],
              rev: 2,
            }),
          },
        },
      }),
    );

    session.reloadFromStorage();
    expect(session.run).toBe("reviewing");
    expect(session.currentQuestion?.id).toBe("b");
    expect(session.reviewDoneCount).toBe(1);
  });

  it("复习中：远端已完成今日整轮复习 → 重读后立刻收尾回首页", () => {
    const hash = "memory_reload_review_done";
    const today = dayKeyOf(BASE_TIME);
    const dueYesterday = studyDay(BASE_TIME - DAY);
    const dueTomorrow = studyDay(BASE_TIME + DAY);
    const toasts: string[] = [];

    localStorage.setItem(
      STORAGE_PREFIX_STATE + hash,
      JSON.stringify({
        ...emptyState(),
        memory: {
          progress: {
            a: { ...createReviewProgress(BASE_TIME), nextDue: dueYesterday, rev: 1 },
          },
          settings: createDefaultMemorySettings(),
          sessions: {
            review: createReviewSession({
              day: today,
              queue: ["a"],
              currentId: "a",
              rev: 1,
            }),
          },
        },
      }),
    );

    const session = makeSession(["a"], {
      hash,
      toast: (title) => toasts.push(title),
    });
    session.startReview();
    expect(session.run).toBe("reviewing");
    expect(session.currentQuestion?.id).toBe("a");

    // 模拟远端已将今天所有待复习卡全部完成
    localStorage.setItem(
      STORAGE_PREFIX_STATE + hash,
      JSON.stringify({
        ...emptyState(),
        memory: {
          progress: {
            a: { ...createReviewProgress(BASE_TIME), nextDue: dueTomorrow, rev: 2 },
          },
          settings: createDefaultMemorySettings(),
          sessions: {
            review: createReviewSession({
              day: today,
              queue: [],
              currentId: null,
              doneIds: ["a"],
              touchedIds: ["a"],
              rev: 2,
            }),
          },
        },
      }),
    );

    session.reloadFromStorage();
    expect(session.run).toBe("idle");
    expect(session.currentQuestion).toBeNull();
    expect(toasts).toContain("本轮复习完成");
  });

  it("学习中：远端已学完本轮 → 重读后立刻收尾回首页", () => {
    const hash = "memory_reload_learning_done";
    const today = dayKeyOf(BASE_TIME);
    const dueTomorrow = studyDay(BASE_TIME + DAY);

    const session = makeSession(["a", "b"], { hash });
    session.startLearning();
    expect(session.run).toBe("learning");

    // 模拟远端学完了整轮（两张卡都进入 reviewing，learning session 已清空）
    localStorage.setItem(
      STORAGE_PREFIX_STATE + hash,
      JSON.stringify({
        ...emptyState(),
        memory: {
          progress: {
            a: { ...createReviewProgress(BASE_TIME), nextDue: dueTomorrow, rev: 2 },
            b: { ...createReviewProgress(BASE_TIME), nextDue: dueTomorrow, rev: 2 },
          },
          settings: createDefaultMemorySettings(),
          learnedDay: today,
        },
      }),
    );

    session.reloadFromStorage();
    expect(session.run).toBe("idle");
    expect(session.currentQuestion).toBeNull();
    expect(session.hasOngoingRound).toBe(false);
  });
});

describe("记忆模式：复习间隔预览（reviewIntervalPreview）", () => {
  it("学习模式返回 null；复习模式答案页按判分前快照投影，降级后仍保持一致", () => {
    const learnSession = makeSession(["a"], { hash: "memory_preview_learn" });
    learnSession.startLearning();
    expect(learnSession.reviewIntervalPreview).toBeNull();

    const hash = "memory_preview_review";
    const card = {
      ...createReviewProgress(BASE_TIME - 10 * DAY),
      level: 3,
      stability: 10,
      difficulty: 5,
      reps: 3,
      lastReview: BASE_TIME - 10 * DAY,
      nextDue: startOfDay(BASE_TIME),
    };
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: { a: card },
        settings: createDefaultMemorySettings(),
      },
    });
    const session = makeSession(["a"], { hash, now: BASE_TIME });
    session.startReview();

    const askingPreview = session.reviewIntervalPreview;
    expect(askingPreview).not.toBeNull();
    expect(askingPreview?.forget).toMatch(/^\d+ 天$/);
    expect(askingPreview?.fuzzy).toMatch(/^\d+ 天$/);
    expect(askingPreview?.know).toMatch(/^(\d+ 天|毕业)$/);

    // 答案页「知道」：三档预览与题干页完全一致
    session.pick("know");
    flushSync();
    expect(session.reviewIntervalPreview).toEqual(askingPreview);

    // 答案页改判「模糊」：虽然 progress[a] 已被改写，但预览仍按判分前快照投影
    session.markAsFuzzy();
    flushSync();
    expect(session.reviewIntervalPreview).toEqual(askingPreview);

    // 答案页再改判「记错了」：预览仍一致
    session.markAsWrong();
    flushSync();
    expect(session.reviewIntervalPreview).toEqual(askingPreview);
  });

  it("本轮已因「模糊」降级并重新入队后，知道 / 模糊预览保持已结算间隔，忘记仍按入轮基准重算", () => {
    const hash = "memory_preview_requeued";
    const card = {
      ...createReviewProgress(BASE_TIME - 15 * DAY),
      level: 4,
      stability: 15,
      difficulty: 5,
      reps: 4,
      lastReview: BASE_TIME - 15 * DAY,
      nextDue: startOfDay(BASE_TIME),
    };
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: { a: card },
        settings: createDefaultMemorySettings(),
      },
    });
    const session = makeSession(["a"], { hash, now: BASE_TIME });
    session.startReview();

    const firstPreview = session.reviewIntervalPreview!;
    // 第一次选模糊并点下一题重新入队
    session.pick("fuzzy");
    flushSync();
    session.advanceQuestionFlow();
    flushSync();

    // 重新回到题干页：知道 / 模糊都不会再改长期进度，均保持 firstPreview.fuzzy
    const requeuedPreview = session.reviewIntervalPreview!;
    expect(requeuedPreview.know).toBe(firstPreview.fuzzy);
    expect(requeuedPreview.fuzzy).toBe(firstPreview.fuzzy);
    expect(requeuedPreview.forget).toBe(firstPreview.forget);
  });
});
