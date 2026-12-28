// @vitest-environment node
import { describe, expect, it } from "vitest";
import { MemorySession } from "@/features/memory/MemorySession.svelte";
import { buildMemoryPoolSnapshot } from "@/features/memory/pool";
import {
  createDefaultSettings,
  createDefaultUiPreferences,
  saveState,
} from "@/store";
import { createDefaultMemorySettings } from "@/features/memory/settings";
import {
  addDays,
  createReviewProgress,
  studyDay,
} from "@/features/memory/algorithm";
import { FIXED_NOW } from "./helpers/fixtures";
import type { MemoryBank } from "@/source/types";
import type { MemoryQuestion, StoredState } from "@/types";

function makeMemoryQuestions(ids: string[]): MemoryQuestion[] {
  return ids.map((id) => ({
    id,
    type: "memory",
    question: `题干-${id}`,
    answer: `答案-${id}`,
  }));
}

function makeMemoryBank(ids: string[], bankId = "mem-pool-test"): MemoryBank {
  return {
    id: bankId,
    name: "记忆活动池测试",
    mode: "memory",
    questions: makeMemoryQuestions(ids),
  };
}

function makeSession(
  ids: string[],
  options: {
    bankId?: string;
    state?: Partial<StoredState>;
    now?: number;
  } = {},
): MemorySession {
  const bankId =
    options.bankId ?? `mem-pool-${Math.random().toString(36).slice(2, 8)}`;
  const bank = makeMemoryBank(ids, bankId);
  if (options.state) {
    saveState(bankId, {
      masteredIds: [],
      masteredMistakes: {},
      activePool: [],
      currentRound: 0,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
      ...options.state,
    });
  }
  return new MemorySession(
    bank,
    { flash: () => {}, toast: () => {} },
    undefined,
    { now: () => options.now ?? FIXED_NOW },
  );
}

describe("记忆模式活动池纯投影与排序", () => {
  it("idle 状态下活动池为空", () => {
    const session = makeSession(["q1", "q2", "q3"]);
    expect(session.pool).toEqual({ mastered: [], learning: [] });
  });

  it("学习模式：剔除当前题；仅点击下一题时变化，已掌握放分割线上方（越新越下），未掌握放分割线下方（越新越上）", () => {
    const session = makeSession(["q1", "q2", "q3", "q4", "q5"], {
      state: {
        settings: {
          ...createDefaultSettings(),
          selectionMode: "sequential",
          correctStreakToMaster: 1,
        },
        memory: {
          progress: {},
          settings: {
            ...createDefaultMemorySettings(),
            roundTarget: 4,
            lockRoundPool: true,
          },
        },
      },
    });

    session.startLearning({ silent: true });
    const first = session.currentQuestion!.id;
    const initialBelow = session.pool.learning.map((e) => e.id);
    expect(initialBelow).not.toContain(first);
    expect(initialBelow).toHaveLength(3);
    expect(session.pool.mastered.map((e) => e.id)).toEqual([]);

    // 1. 选「忘记」但尚未点下一题：活动池不变
    session.pick("forget");
    expect(session.pool.mastered.map((e) => e.id)).toEqual([]);
    expect(session.pool.learning.map((e) => e.id)).toEqual(initialBelow);

    // 点下一题：first 未掌握，排到分割线下方第一位；当前题变为 second（从池中抽出）
    session.advanceQuestionFlow();
    const second = session.currentQuestion!.id;
    expect(second).toBe(initialBelow[0]);
    expect(session.pool.mastered.map((e) => e.id)).toEqual([]);
    expect(session.pool.learning.map((e) => e.id)).toEqual([
      first,
      initialBelow[1],
      initialBelow[2],
    ]);

    // 2. second 选「模糊」点下一题：second 排在 first 上方（越新越上）
    session.pick("fuzzy");
    session.advanceQuestionFlow();
    const third = session.currentQuestion!.id;
    expect(third).toBe(initialBelow[1]);
    expect(session.pool.mastered.map((e) => e.id)).toEqual([]);
    expect(session.pool.learning.map((e) => e.id)).toEqual([
      second,
      first,
      initialBelow[2],
    ]);

    // 3. third 选「知道」（连对达标 1/1）但尚未点下一题：活动池仍不变
    session.pick("know");
    expect(session.pool.mastered.map((e) => e.id)).toEqual([]);
    expect(session.pool.learning.map((e) => e.id)).toEqual([
      second,
      first,
      initialBelow[2],
    ]);

    // 点下一题：third 进入分割线上方；当前题变为 fourth
    session.advanceQuestionFlow();
    const fourth = session.currentQuestion!.id;
    expect(fourth).toBe(initialBelow[2]);
    expect(session.pool.mastered.map((e) => e.id)).toEqual([third]);
    expect(session.pool.learning.map((e) => e.id)).toEqual([second, first]);

    // 4. fourth 掌握并点下一题：fourth 排在 third 下方（先掌握在上、后掌握在下）
    session.pick("know");
    session.advanceQuestionFlow();
    expect(session.currentQuestion?.id).toBe(first);
    expect(session.pool.mastered.map((e) => e.id)).toEqual([third, fourth]);
    expect(session.pool.learning.map((e) => e.id)).toEqual([second]);
  });

  it("学习模式补新题时：新补入的未学卡片排在已出现过未掌握的卡片下方", () => {
    const questions = makeMemoryQuestions(["q1", "q2", "q3", "q4", "q5"]);
    const questionsById = new Map(questions.map((q) => [q.id, q]));

    const snapshot = buildMemoryPoolSnapshot({
      run: { kind: "learning", queue: ["q3", "q2", "q1", "q5"] },
      currentId: "q3",
      round: {
        goal: 4,
        cardIds: ["q1", "q2", "q3", "q4", "q5"],
        masteredIds: ["q4"],
        answers: 3,
      },
      progress: {
        q1: { state: "learning", level: 0, streak: 1, nextDue: 0, lapses: 0 },
        q2: { state: "learning", level: 0, streak: 0, nextDue: 0, lapses: 1 },
        q4: {
          state: "reviewing",
          level: 1,
          streak: 0,
          nextDue: FIXED_NOW,
          lapses: 0,
        },
      },
      questionsById,
      streakToLearn: 3,
      requeueOrder: { q1: 1, q2: 2 },
    });

    expect(snapshot.mastered.map((e) => e.id)).toEqual(["q4"]);
    // q2 (seq 2) > q1 (seq 1) > q5 (unseen refilled)
    expect(snapshot.learning.map((e) => e.id)).toEqual(["q2", "q1", "q5"]);
    expect(snapshot.learning[0].seen).toBe(true);
    expect(snapshot.learning[2].seen).toBe(false);
  });

  it("复习模式：本轮复习完成放分割线上方（越新越下），忘记/模糊未完成放分割线下方（越新越上）", () => {
    const today = studyDay(FIXED_NOW);
    const pastDue = addDays(today, -3);
    const progress = Object.fromEntries(
      ["r1", "r2", "r3", "r4"].map((id) => [
        id,
        { ...createReviewProgress(pastDue), nextDue: pastDue },
      ]),
    );

    const session = makeSession(["r1", "r2", "r3", "r4"], {
      state: {
        settings: {
          ...createDefaultSettings(),
          correctStreakToMaster: 2,
        },
        memory: {
          progress,
          settings: createDefaultMemorySettings(),
        },
      },
    });

    session.startReview({ silent: true });
    const first = session.currentQuestion!.id;
    const initialBelow = session.pool.learning.map((e) => e.id);
    expect(initialBelow).not.toContain(first);
    expect(initialBelow).toHaveLength(3);

    // 第 1 题忘记 → 答案页尚未变化
    session.pick("forget");
    expect(session.pool.mastered).toHaveLength(0);
    expect(session.pool.learning.map((e) => e.id)).toEqual(initialBelow);

    // 点下一题 → 第 1 题到分割线下方第一位
    session.advanceQuestionFlow();
    const second = session.currentQuestion!.id;
    expect(session.pool.mastered).toHaveLength(0);
    expect(session.pool.learning[0].id).toBe(first);
    expect(session.pool.learning.map((e) => e.id)).not.toContain(second);

    // 第 2 题知道（默认目标 1 次即完成）→ 答案页尚未变化
    session.pick("know");
    expect(session.pool.mastered).toHaveLength(0);

    // 点下一题 → 第 2 题进入分割线上方
    session.advanceQuestionFlow();
    const third = session.currentQuestion!.id;
    expect(session.pool.mastered.map((e) => e.id)).toEqual([second]);
    expect(session.pool.learning[0].id).toBe(first);
    expect(session.pool.learning.map((e) => e.id)).not.toContain(third);

    // 第 3 题知道 → 点下一题 → 排在 second 下方
    session.pick("know");
    session.advanceQuestionFlow();
    expect(session.pool.mastered.map((e) => e.id)).toEqual([second, third]);
  });

  it("togglePool 切换 ui.showPool 并持久化", () => {
    const session = makeSession(["q1", "q2"]);
    expect(session.appState.ui.showPool).toBe(false);
    session.togglePool();
    expect(session.appState.ui.showPool).toBe(true);
    session.togglePool();
    expect(session.appState.ui.showPool).toBe(false);
  });
});
