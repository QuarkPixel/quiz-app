import { describe, expect, it } from "vitest";
import { MemorySession } from "@/features/memory/MemorySession.svelte";
import type { MemoryBank } from "@/source/types";
import { saveState, loadStoredState } from "@/store";
import { studyDay } from "@/features/memory/algorithm";

const NOW = new Date(2026, 5, 10, 10, 0, 0).getTime();

function createMemoryBank(count = 4): MemoryBank {
  return {
    hash: "aabbccdd11223344",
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
    const stored = loadStoredState(bank.hash);
    stored.settings.correctStreakToMaster = 2;
    saveState(bank.hash, stored);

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
    const stored = loadStoredState(bank.hash);
    stored.settings.correctStreakToMaster = 2;
    const dueToday = studyDay(NOW);
    stored.memory = {
      progress: {
        m1: { state: "reviewing", level: 1, streak: 0, nextDue: dueToday, lapses: 0 },
        m2: { state: "reviewing", level: 1, streak: 0, nextDue: dueToday, lapses: 0 },
        m3: { state: "reviewing", level: 1, streak: 0, nextDue: dueToday, lapses: 0 },
      },
      settings: { graduateLevel: 7, roundTarget: 5, lockRoundPool: false },
    };
    saveState(bank.hash, stored);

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
    const stored = loadStoredState(bank.hash);
    stored.settings.correctStreakToMaster = 2;
    saveState(bank.hash, stored);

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
    // 改判「记错了」回到中间态
    session.markAsWrong();
    expect(session.learningRoundProgress.done).toBe(before.done);
  });

  it("bankLearningProgress reflects overall bank mastery across unlearned/learning/reviewing/mastered", () => {
    localStorage.clear();
    const bank = createMemoryBank(5);
    const stored = loadStoredState(bank.hash);
    stored.memory = {
      progress: {
        m1: { state: "mastered", level: 0, streak: 0, nextDue: 0, lapses: 0 },
        m2: { state: "reviewing", level: 5, streak: 0, nextDue: NOW, lapses: 0 },
        m3: { state: "learning", level: 0, streak: 1, nextDue: 0, lapses: 0 },
      },
      settings: { graduateLevel: 7, roundTarget: 5, lockRoundPool: false },
    };
    saveState(bank.hash, stored);

    const session = createSession(bank);
    const overall = session.bankLearningProgress;
    expect(overall.total).toBe(5);
    expect(overall.done).toBe(1); // m1 mastered
    expect(overall.seen).toBe(2); // m2 reviewing + m3 learning
    expect(overall.segments.filter((s) => s.widthPercent > 0)).toHaveLength(2);
  });
});
