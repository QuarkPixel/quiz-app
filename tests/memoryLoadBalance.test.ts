import { describe, expect, it } from "vitest";
import {
  addDays,
  buildReviewLoadMap,
  createReviewProgress,
  diffDays,
  learningGraduationPlan,
  pickBalancedInterval,
  previewReviewIntervals,
  reviewLoadWindow,
  startOfDay,
  studyDay,
} from "../src/features/memory/algorithm";
import { applyMemoryAnswerTransition } from "../src/features/memory/answer";
import { IDLE_FLOW, startReview as beginReviewRun } from "../src/features/memory/flow";
import { normalizeMemoryProgress } from "../src/features/memory/normalize";
import {
  createReviewSession,
  mergeReviewSession,
  normalizeReviewSession,
} from "../src/features/memory/session";
import { createDefaultMemorySettings } from "../src/features/memory/settings";
import type { MemoryProgress, RuntimeState } from "../src/types";

const BASE_TIME = new Date(2025, 0, 10, 12, 0).getTime();
const TODAY = studyDay(BASE_TIME);

function baseRuntime(progress: Record<string, MemoryProgress>): RuntimeState {
  return {
    activePool: [],
    masteredIds: [],
    masteredMistakes: {},
    currentRound: 0,
    settings: {
      activePoolSize: 5,
      correctStreakToMaster: 3,
      selectionMode: "random",
      autoAdvanceCorrect: false,
      allowSkip: false,
    },
    ui: { sidebarCollapsed: false },
    filterType: "all",
    memory: {
      progress,
      settings: createDefaultMemorySettings(),
    },
  };
}

describe("记忆模式：混合打分负载均衡与学习出池分档", () => {
  it("学习出池锚点统一为第 1 天，按 忘记 / 模糊 / 一路知道 放宽顺延窗口", () => {
    expect(learningGraduationPlan(1, false)).toEqual({
      baseDays: 1,
      window: [1, 1],
      initialStability: 1,
    });
    expect(learningGraduationPlan(1, true)).toEqual({
      baseDays: 1,
      window: [1, 1],
      initialStability: 1,
    });
    expect(learningGraduationPlan(0, true)).toEqual({
      baseDays: 1,
      window: [1, 2],
      initialStability: 1,
    });
    expect(learningGraduationPlan(0, false)).toEqual({
      baseDays: 1,
      window: [1, 3],
      initialStability: 1,
    });
  });

  it("窗口大小随理想间隔平滑放宽，短期巩固不挪动", () => {
    expect(reviewLoadWindow(1)).toEqual([1, 1]);
    expect(reviewLoadWindow(2)).toEqual([2, 2]);
    expect(reviewLoadWindow(4)).toEqual([3, 5]);
    expect(reviewLoadWindow(14)).toEqual([12, 16]);
    expect(reviewLoadWindow(40)).toEqual([36, 44]);
    expect(reviewLoadWindow(120)).toEqual([115, 125]);
  });

  it("混合打分：小差距时不乱挪，大波峰时果断挪，并列时略倾向提前", () => {
    // 间隔 4 天，挪 1 天相对偏离 25%，代价 8 * 0.25 = 2 题：只少 1 题时留在第 4 天
    const mild = new Map<number, number>([
      [3, 4],
      [4, 5],
      [5, 4],
    ]);
    expect(pickBalancedInterval(4, mild)).toBe(4);

    // 第 4 天出现大波峰，第 3 / 5 天并列较少：果断提前到第 3 天
    const peak = new Map<number, number>([
      [3, 2],
      [4, 12],
      [5, 2],
    ]);
    expect(pickBalancedInterval(4, peak)).toBe(3);

    // 长间隔 14 天，挪 2 天代价仅 8 * 2/14 ≈ 1.14 题：轻松填平第 12 天谷底
    const medium = new Map<number, number>([
      [12, 2],
      [13, 4],
      [14, 5],
      [15, 4],
      [16, 3],
    ]);
    expect(pickBalancedInterval(14, medium)).toBe(12);
  });

  it("同一轮学完 6 题（2 忘记 / 2 模糊 / 2 一路知道）优先落第 1 天，题多时顺延至第 2/3 天", () => {
    const progress: Record<string, MemoryProgress> = {};
    const add = (id: string, lapses: number, fuzzy: boolean) => {
      const loadMap = buildReviewLoadMap(progress, BASE_TIME);
      progress[id] = createReviewProgress(BASE_TIME, lapses, { fuzzy, loadMap });
    };

    add("f1", 1, false);
    add("f2", 1, false);
    add("m1", 0, true);
    add("m2", 0, true);
    add("c1", 0, false);
    add("c2", 0, false);

    const byDay = new Map<number, number>();
    for (const item of Object.values(progress)) {
      const offset = diffDays(TODAY, item.nextDue);
      byDay.set(offset, (byDay.get(offset) ?? 0) + 1);
    }

    expect(byDay.get(1)).toBe(3);
    expect(byDay.get(2)).toBe(2);
    expect(byDay.get(3)).toBe(1);
  });

  it("学习阶段 fuzzy 标记可持久化净化，并在出池后不再保留", () => {
    const learningWithFuzzy = normalizeMemoryProgress({
      state: "learning",
      level: 0,
      streak: 1,
      nextDue: 0,
      lapses: 0,
      fuzzy: true,
      rev: 3,
    });
    expect(learningWithFuzzy?.fuzzy).toBe(true);

    // 老数据缺失 fuzzy 时保持省略
    const legacyLearning = normalizeMemoryProgress({
      state: "learning",
      level: 0,
      streak: 1,
      nextDue: 0,
      lapses: 0,
      rev: 3,
    });
    expect(legacyLearning?.fuzzy).toBeUndefined();

    // 经 applyMemoryAnswerTransition 点「模糊」后写入 fuzzy: true，出池时按模糊档分流
    let state = baseRuntime({});
    let flow = IDLE_FLOW;
    const afterFuzzy = applyMemoryAnswerTransition({
      run: "learning",
      questionId: "q1",
      kind: "fuzzy",
      baseState: state,
      flow,
      streakToLearn: 1,
      requiredStreak: 1,
      now: BASE_TIME,
      savedSessions: undefined,
    });
    expect(afterFuzzy.state.memory?.progress.q1.fuzzy).toBe(true);

    const afterKnow = applyMemoryAnswerTransition({
      run: "learning",
      questionId: "q1",
      kind: "know",
      baseState: afterFuzzy.state,
      flow: afterFuzzy.flow,
      streakToLearn: 1,
      requiredStreak: 1,
      now: BASE_TIME,
      savedSessions: undefined,
    });
    const graduated = afterKnow.state.memory?.progress.q1;
    expect(graduated?.state).toBe("reviewing");
    expect(graduated?.fuzzy).toBeUndefined();
    expect(graduated?.stability).toBe(1);
  });

  it("复习按钮间隔预览与实际负载均衡落盘结果一致", () => {
    const baseCard: MemoryProgress = {
      state: "reviewing",
      level: 2,
      streak: 0,
      nextDue: TODAY,
      lapses: 0,
      stability: 4,
      difficulty: 5.28,
      lastReview: addDays(TODAY, -4),
    };
    const progress: Record<string, MemoryProgress> = { target: baseCard };
    // 把理想天数（大约第 14 天）塞满，逼迫负载均衡提前
    for (let i = 0; i < 12; i += 1) {
      progress[`crowd_${i}`] = {
        ...baseCard,
        nextDue: addDays(TODAY, 14),
      };
    }

    const settings = createDefaultMemorySettings();
    const loadMap = buildReviewLoadMap(progress, BASE_TIME, "target");
    const preview = previewReviewIntervals(baseCard, settings, BASE_TIME, loadMap);
    const previewNoLoad = previewReviewIntervals(baseCard, settings, BASE_TIME);
    expect(preview.know).not.toBe(previewNoLoad.know);
  });

  it("MemoryReviewSession.penalties 跨刷新净化与同步合并均保留，升级 模糊→忘记 正常结算", () => {
    const baseCard: MemoryProgress = {
      state: "reviewing",
      level: 3,
      streak: 0,
      nextDue: TODAY,
      lapses: 0,
      stability: 10,
      difficulty: 5.28,
      lastReview: addDays(TODAY, -10),
      rev: 1,
    };
    const session = createReviewSession({
      day: 20250110,
      queue: ["q1"],
      currentId: "q1",
      answered: false,
      doneIds: [],
      touchedIds: ["q1"],
      targets: { q1: 3 },
      failed: ["q1"],
      streaks: { q1: 0 },
      penalties: { q1: { kind: "fuzzy", base: baseCard } },
      rev: 2,
    });

    const restored = normalizeReviewSession(JSON.parse(JSON.stringify(session)));
    expect(restored?.penalties?.q1).toEqual({ kind: "fuzzy", base: baseCard });

    // 同步合并：一侧是 fuzzy，另一侧是 forget → 保留更严重的 forget
    const forgetSide = createReviewSession({
      ...session,
      penalties: { q1: { kind: "forget", base: baseCard } },
      rev: 3,
    });
    const mergedAB = mergeReviewSession(session, forgetSide);
    const mergedBA = mergeReviewSession(forgetSide, session);
    expect(mergedAB?.penalties?.q1.kind).toBe("forget");
    expect(mergedBA?.penalties?.q1.kind).toBe("forget");

    // 用恢复出来的 penalties 在复习流里点「忘记」，能从 baseCard 正常升级结算
    const restoredFlow = beginReviewRun(["q1"], {
      target: restored!.targets,
      reviewed: restored!.doneIds,
      touched: restored!.touchedIds,
      failed: restored!.failed,
      streaks: restored!.streaks,
      penalties: restored!.penalties,
    });
    const upgraded = applyMemoryAnswerTransition({
      run: "reviewing",
      questionId: "q1",
      kind: "forget",
      baseState: baseRuntime({
        q1: { ...baseCard, stability: 12, nextDue: addDays(TODAY, 12) },
      }),
      flow: restoredFlow,
      streakToLearn: 3,
      requiredStreak: 3,
      now: BASE_TIME,
      savedSessions: undefined,
    });
    expect(upgraded.state.memory?.progress.q1.lapses).toBe(1);
    expect(upgraded.flow.run.kind === "reviewing" && upgraded.flow.run.review.penalties?.q1.kind).toBe("forget");
  });
});
