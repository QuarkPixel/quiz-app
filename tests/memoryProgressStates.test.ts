import { describe, expect, it } from "vitest";
import { MemorySession } from "@/features/memory/MemorySession.svelte";
import {
  computeSegmentedProgressRatio,
  getLearningLevelWeight,
} from "@/features/quiz/learningProgress";
import type { MemoryBank } from "@/source/types";
import { saveState, loadStoredState } from "@/store";
import { studyDay } from "@/features/memory/algorithm";
import { dayKeyOf } from "@/features/memory/day";

const NOW = new Date(2026, 5, 10, 10, 0, 0).getTime();

function createMemoryBank(count = 4): MemoryBank {
  return {
    id: "aabbccdd11223344",
    name: "记忆测试库",
    mode: "memory",
    questions: Array.from({ length: count }, (_, i) => ({
      id: `m${i + 1}`,
      type: "memory" as const,
      question: `卡片 ${i + 1}`,
      answer: `答案 ${i + 1}`,
    })),
  };
}

function createSession(bank: MemoryBank): MemorySession {
  return new MemorySession(
    bank,
    { flash: () => undefined, toast: () => undefined },
    undefined,
    { now: () => NOW },
  );
}

describe("Memory 3-state progress projection", () => {
  it("learning mode: unseen stays gray, seen-unmastered enters intermediate state, mastered turns green", () => {
    localStorage.clear();
    const bank = createMemoryBank(3);
    const stored = loadStoredState(bank.id);
    stored.settings.correctStreakToMaster = 2;
    saveState(bank.id, stored);

    const session = createSession(bank);
    session.startLearning();

    // 刚开轮还没答过：全是未显示（灰），seen = 0, done = 0
    expect(session.learningRoundProgress.done).toBe(0);
    expect(session.learningRoundProgress.seen).toBe(0);
    expect(session.learningRoundProgress.total).toBe(3);

    // 第一题答「忘记」→ 进入中间状态（黄）
    session.pick("forget");
    expect(session.learningRoundProgress.done).toBe(0);
    expect(session.learningRoundProgress.seen).toBe(1);
    expect(session.learningRoundProgress.segments.length).toBeGreaterThan(0);

    // 下一题答「知道」（连对 1/2，未掌握）→ 同样进入中间状态
    session.advanceQuestionFlow();
    session.pick("know");
    expect(session.learningRoundProgress.done).toBe(0);
    expect(session.learningRoundProgress.seen).toBe(2);
  });

  it("review mode: first-try know skips intermediate state directly to green; forget/fuzzy enters intermediate state", () => {
    localStorage.clear();
    const bank = createMemoryBank(3);
    const stored = loadStoredState(bank.id);
    stored.settings.correctStreakToMaster = 2;
    const dueToday = studyDay(NOW);
    stored.memory = {
      progress: {
        m1: {
          state: "reviewing",
          level: 2,
          streak: 0,
          nextDue: dueToday,
          lapses: 0,
        },
        m2: {
          state: "reviewing",
          level: 2,
          streak: 0,
          nextDue: dueToday,
          lapses: 0,
        },
        m3: {
          state: "reviewing",
          level: 2,
          streak: 0,
          nextDue: dueToday,
          lapses: 0,
        },
      },
      settings: {
        graduateReviews: 4,
        targetRetention: 0.9,
        roundTarget: 5,
        lockRoundPool: false,
      },
    };
    saveState(bank.id, stored);

    const session = createSession(bank);
    session.startReview();

    // 开轮未答过：done = 0, seen = 0
    expect(session.reviewRoundProgress.done).toBe(0);
    expect(session.reviewRoundProgress.seen).toBe(0);
    expect(session.reviewRoundProgress.total).toBe(3);

    // 第一题（目标=1）直接答「知道」→ 答案页就变绿，不经过黄色，结算后不再重复计数
    session.pick("know");
    expect(session.reviewRoundProgress.done).toBe(1);
    expect(session.reviewRoundProgress.seen).toBe(0);
    session.advanceQuestionFlow();
    expect(session.reviewRoundProgress.done).toBe(1);
    expect(session.reviewRoundProgress.seen).toBe(0);

    // 第二题答「模糊」→ 留在队列中，进入中间状态（黄）
    session.pick("fuzzy");
    expect(session.reviewRoundProgress.done).toBe(1);
    expect(session.reviewRoundProgress.seen).toBe(1);
    expect(session.reviewRoundProgress.segments.length).toBeGreaterThan(0);
  });

  it("answer page counts a just-settled card as done immediately (no gray gap between yellow and green)", () => {
    localStorage.clear();
    const bank = createMemoryBank(2);
    const stored = loadStoredState(bank.id);
    stored.settings.correctStreakToMaster = 2;
    saveState(bank.id, stored);

    const session = createSession(bank);
    session.startLearning();
    const first = session.currentQuestion?.id;
    // 学习：同一张卡连对两次毕业，第二次判分的答案页就应从黄变绿
    session.pick("know");
    session.advanceQuestionFlow();
    while (session.currentQuestion?.id !== first) {
      session.pick("forget");
      session.advanceQuestionFlow();
    }
    const before = session.learningRoundProgress;
    session.pick("know");
    const after = session.learningRoundProgress;
    expect(after.done).toBe(before.done + 1);
    expect(after.done + after.seen).toBe(before.done + before.seen);
    // 改判「忘记」回到中间态
    session.changeAnswer("forget");
    expect(session.learningRoundProgress.done).toBe(before.done);
  });

  it("bankLearningProgress reflects overall bank mastery across unlearned/learning/reviewing/mastered", () => {
    localStorage.clear();
    const bank = createMemoryBank(5);
    const stored = loadStoredState(bank.id);
    stored.memory = {
      progress: {
        m1: { state: "mastered", level: 0, streak: 0, nextDue: 0, lapses: 0 },
        m2: {
          state: "reviewing",
          level: 5,
          streak: 0,
          nextDue: NOW,
          lapses: 0,
        },
        m3: { state: "learning", level: 0, streak: 1, nextDue: 0, lapses: 0 },
      },
      settings: {
        graduateReviews: 4,
        targetRetention: 0.9,
        roundTarget: 5,
        lockRoundPool: false,
      },
    };
    saveState(bank.id, stored);

    const session = createSession(bank);
    const overall = session.bankLearningProgress;
    expect(overall.total).toBe(5);
    expect(overall.done).toBe(1); // m1 mastered
    expect(overall.seen).toBe(2); // m2 reviewing + m3 learning
    expect(overall.segments.filter((s) => s.widthPercent > 0)).toHaveLength(2);
  });

  it("review mode: weighted progress ratio counts partial streak without inflating mastered count", () => {
    localStorage.clear();
    const bank = createMemoryBank(2);
    const stored = loadStoredState(bank.id);
    stored.settings.correctStreakToMaster = 2;
    const dueToday = studyDay(NOW);
    stored.memory = {
      progress: {
        m1: {
          state: "reviewing",
          level: 2,
          streak: 0,
          nextDue: dueToday,
          lapses: 0,
        },
        m2: {
          state: "reviewing",
          level: 2,
          streak: 0,
          nextDue: dueToday,
          lapses: 0,
        },
      },
      settings: {
        graduateReviews: 4,
        targetRetention: 0.9,
        roundTarget: 5,
        lockRoundPool: false,
      },
    };
    saveState(bank.id, stored);

    // 边界：总数为 0 时百分比为 0
    expect(
      computeSegmentedProgressRatio({
        done: 0,
        seen: 0,
        total: 0,
        segments: [],
      }),
    ).toBe(0);
    // 边界：层级权重符合 (maxLevel - level) / maxLevel
    expect(getLearningLevelWeight(2, 2)).toBe(0);
    expect(getLearningLevelWeight(1, 2)).toBe(0.5);

    const session = createSession(bank);
    session.startReview();
    expect(computeSegmentedProgressRatio(session.reviewRoundProgress)).toBe(0);

    // 答「忘记」进入重学（target = 2, streak = 0）：权重为 0
    const targetCardId = session.currentQuestion!.id;
    session.pick("forget");
    expect(session.reviewRoundProgress.done).toBe(0);
    expect(session.reviewRoundProgress.seen).toBe(1);
    expect(computeSegmentedProgressRatio(session.reviewRoundProgress)).toBe(0);
    session.advanceQuestionFlow();

    // 等再次抽到该卡并答一次「知道」（streak = 1 / 2）：计入 0.5 题权重 → 25%，done 仍为 0
    // （等待期间另一张卡也被标记为 forget，所以 seen 为 2，但另一张卡 streak = 0 权重为 0）
    while (session.currentQuestion?.id !== targetCardId) {
      session.pick("forget");
      session.advanceQuestionFlow();
    }
    session.pick("know");
    expect(session.reviewRoundProgress.done).toBe(0);
    expect(session.reviewRoundProgress.seen).toBe(2);
    expect(
      computeSegmentedProgressRatio(session.reviewRoundProgress),
    ).toBeCloseTo(0.25, 6);

    // 改判「忘记」回退：streak 清零，进度回退到 0
    session.changeAnswer("forget");
    expect(session.reviewRoundProgress.done).toBe(0);
    expect(computeSegmentedProgressRatio(session.reviewRoundProgress)).toBe(0);

    // 改回「知道」→ 等待期间另一张卡也答对 1 次（0.5 权重）→ 再次抽到目标卡并答「知道」（达标 2 / 2）：
    // done = 1（50%）+ 另一张卡 seen = 1 且 streak = 1/2（25%）= 75%
    session.changeAnswer("know");
    session.advanceQuestionFlow();
    while (session.currentQuestion?.id !== targetCardId) {
      session.pick("know");
      session.advanceQuestionFlow();
    }
    session.pick("know");
    expect(session.reviewRoundProgress.done).toBe(1);
    expect(session.reviewRoundProgress.seen).toBe(1);
    expect(
      computeSegmentedProgressRatio(session.reviewRoundProgress),
    ).toBeCloseTo(0.75, 6);
  });

  it("review mode: normalizes card progress weight when correctStreakToMaster changes mid-session", () => {
    localStorage.clear();
    const bank = createMemoryBank(2);
    const stored = loadStoredState(bank.id);
    stored.settings.correctStreakToMaster = 4;
    const dueToday = studyDay(NOW);
    stored.memory = {
      progress: {
        m1: {
          state: "reviewing",
          level: 2,
          streak: 0,
          nextDue: dueToday,
          lapses: 0,
        },
        m2: {
          state: "reviewing",
          level: 2,
          streak: 0,
          nextDue: dueToday,
          lapses: 0,
        },
      },
      settings: {
        graduateReviews: 4,
        targetRetention: 0.9,
        roundTarget: 5,
        lockRoundPool: false,
      },
      sessions: {
        review: {
          day: dayKeyOf(NOW),
          queue: ["m1", "m2"],
          currentId: "m1",
          doneIds: [],
          touchedIds: ["m1"],
          failed: ["m1"],
          targets: { m1: 2 },
          streaks: { m1: 0 },
          answered: false,
          rev: 1,
        },
      },
    };
    saveState(bank.id, stored);

    // target=2 < correctStreakToMaster=4，streak=0 不应被误算成 (4-2)/4 = 50% 权重
    const sessionRaised = createSession(bank);
    sessionRaised.startReview();
    expect(sessionRaised.reviewRoundProgress.done).toBe(0);
    expect(sessionRaised.reviewRoundProgress.seen).toBe(1);
    expect(
      computeSegmentedProgressRatio(sessionRaised.reviewRoundProgress),
    ).toBe(0);

    // 反过来：target=4 > correctStreakToMaster=2，streak=2 应保留 2/4 = 50% 权重（占 2 题中的 25%）
    stored.settings.correctStreakToMaster = 2;
    stored.memory!.sessions!.review!.targets = { m1: 4 };
    stored.memory!.sessions!.review!.streaks = { m1: 2 };
    saveState(bank.id, stored);

    const sessionLowered = createSession(bank);
    sessionLowered.startReview();
    expect(sessionLowered.reviewRoundProgress.done).toBe(0);
    expect(sessionLowered.reviewRoundProgress.seen).toBe(1);
    expect(
      computeSegmentedProgressRatio(sessionLowered.reviewRoundProgress),
    ).toBeCloseTo(0.25, 6);
  });
});
