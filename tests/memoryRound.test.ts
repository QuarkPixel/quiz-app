// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  addMemoryRoundCards,
  createMemoryRound,
  isMemoryRoundComplete,
  isMemoryRoundUntouched,
  markMemoryRoundAnswered,
  markMemoryRoundMastered,
  memoryRoundDone,
  memoryRoundRemaining,
  migrateLegacyMemoryRound,
  normalizeMemoryRound,
  pruneMemoryRound,
} from "@/features/memory/round";
import {
  learningCooldown,
  pickNextLearningQueue,
} from "@/features/memory/flow";
import { reconcileMemoryRound } from "@/features/memory/roundActions";

/**
 * 学习轮模型的三条不变式（`src/features/memory/round.ts` 文件头）：
 *
 *   1. `masteredIds ⊆ cardIds`
 *   2. `1 ≤ goal ≤ cardIds.length`
 *   3. 池子 = `cardIds - masteredIds`
 *
 * 它们就是「设 5 题、学到第 3 题突然结束」那条 bug 的防线：目标不可能超过
 * 这一批能学出来的数量。
 */

describe("记忆模式：学习轮模型", () => {
  it("开轮时目标取「设置」与「这一批有几道」的小值", () => {
    expect(createMemoryRound(["a", "b", "c", "d", "e"], 5)?.goal).toBe(5);
    expect(createMemoryRound(["a", "b", "c"], 5)?.goal).toBe(3);
    expect(createMemoryRound(["a"], 5)?.goal).toBe(1);
  });

  it("一道卡都没有时开不出一轮", () => {
    expect(createMemoryRound([], 5)).toBeNull();
  });

  it("非法 / 重复的 id 被清掉，目标跟着收敛", () => {
    const round = createMemoryRound(["a", "a", "", "b"], 5)!;
    expect(round.cardIds).toEqual(["a", "b"]);
    expect(round.goal).toBe(2);
  });

  it("补卡不会把目标顶高（目标是开轮时对用户许下的数量）", () => {
    const round = createMemoryRound(["a", "b"], 2)!;
    const grown = addMemoryRoundCards(round, ["c", "d"]);
    expect(grown.cardIds).toEqual(["a", "b", "c", "d"]);
    expect(grown.goal).toBe(2);
    // 重复补同一道不会长第二份
    expect(addMemoryRoundCards(grown, ["c"]).cardIds).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });

  it("掌握一道：计入本轮、离开池子；本轮之外的卡不算", () => {
    const round = createMemoryRound(["a", "b", "c"], 3)!;
    const afterA = markMemoryRoundMastered(round, "a");
    expect(memoryRoundDone(afterA)).toBe(1);
    expect(memoryRoundRemaining(afterA)).toEqual(["b", "c"]);

    // 不在这批里的卡：原样返回（不能凭空把本轮进度顶上去）
    expect(markMemoryRoundMastered(afterA, "z")).toBe(afterA);
    // 重复记同一道也不会数两次
    expect(memoryRoundDone(markMemoryRoundMastered(afterA, "a"))).toBe(1);
  });

  it("学满目标就算这一轮完成", () => {
    let round = createMemoryRound(["a", "b"], 2)!;
    expect(isMemoryRoundComplete(round)).toBe(false);
    round = markMemoryRoundMastered(round, "a");
    expect(isMemoryRoundComplete(round)).toBe(false);
    round = markMemoryRoundMastered(round, "b");
    expect(isMemoryRoundComplete(round)).toBe(true);
  });

  it("读盘净化：目标收敛到这一批的数量，已掌握只留这一批里的", () => {
    const round = normalizeMemoryRound({
      goal: 5,
      cardIds: ["a", "b", "c", "c"],
      masteredIds: ["a", "z"],
    })!;
    expect(round.cardIds).toEqual(["a", "b", "c"]);
    expect(round.goal).toBe(3);
    expect(round.masteredIds).toEqual(["a"]);
  });

  it("读盘净化：题库里没了的卡被剔掉，目标跟着降", () => {
    const round = normalizeMemoryRound(
      { goal: 5, cardIds: ["a", "b", "c"], masteredIds: ["b"] },
      new Set(["a", "b"]),
    )!;
    expect(round.cardIds).toEqual(["a", "b"]);
    expect(round.goal).toBe(2);
    expect(round.masteredIds).toEqual(["b"]);
    // 一张都不剩 → 没有进行中的一轮
    expect(
      normalizeMemoryRound({ goal: 5, cardIds: ["x"] }, new Set(["a"])),
    ).toBeUndefined();
  });

  it("剔除「已经不属于这一轮」的卡，但已掌握的始终留着", () => {
    const round = markMemoryRoundMastered(
      createMemoryRound(["a", "b", "c"], 3)!,
      "b",
    );
    // a 在别处被标熟了（不再是「能学」的卡），c 还能学
    const pruned = pruneMemoryRound(round, (id) => id !== "a" && id !== "b")!;
    // b 已掌握 → 留着（否则本轮进度凭空变少、永远学不完）；a 被剔掉
    expect(pruned.cardIds).toEqual(["b", "c"]);
    expect(pruned.masteredIds).toEqual(["b"]);
    expect(pruned.goal).toBe(2);
  });

  it("旧版三份字段迁移：这一批取池子，目标收敛到学得完的数量", () => {
    const round = migrateLegacyMemoryRound({
      roundGoal: 5,
      roundPoolIds: ["a", "b"],
      activePoolIds: ["a", "b"],
    })!;
    expect(round.cardIds).toEqual(["a", "b"]);
    expect(round.goal).toBe(2);
    // 旧数据没记「哪几道已掌握」，只能从 0 重新数
    expect(round.masteredIds).toEqual([]);

    // 没有池子就没有可续的一轮
    expect(
      migrateLegacyMemoryRound({ roundGoal: 5, activePoolIds: [] }),
    ).toBeUndefined();
  });

  it("旧版迁移：学到一半去复习过的那份，取 `learningPool` 而不是到期队列", () => {
    // 复习期间旧版把学习池挪进 `learningPool`，`activePool` 换成了到期队列
    const round = migrateLegacyMemoryRound({
      roundGoal: 5,
      learningPoolIds: ["a", "b", "c"],
      activePoolIds: ["z"],
    })!;
    expect(round.cardIds).toEqual(["a", "b", "c"]);
    expect(round.goal).toBe(3);
  });
});

describe("记忆模式：这一轮动过没有", () => {
  it("刚开的一轮（没答过、也没掌握过）算没动过", () => {
    const round = createMemoryRound(["a", "b", "c"], 3)!;
    expect(round.answers).toBe(0);
    expect(isMemoryRoundUntouched(round)).toBe(true);
  });

  it("答过一次就算动过（「忘记」也是——它记着答错过一次）", () => {
    const round = markMemoryRoundAnswered(
      createMemoryRound(["a", "b", "c"], 3)!,
    );
    expect(round.answers).toBe(1);
    expect(isMemoryRoundUntouched(round)).toBe(false);
  });

  it("掌握一张也算动过（模型自己认，不靠答数）", () => {
    const round = markMemoryRoundMastered(
      createMemoryRound(["a", "b", "c"], 3)!,
      "a",
    );
    expect(isMemoryRoundUntouched(round)).toBe(false);
  });

  it("答数读盘时保留；缺字段 / 负数都按 0（老数据 = 还没答过）", () => {
    const base = { goal: 2, cardIds: ["a", "b"], masteredIds: [] };
    expect(normalizeMemoryRound({ ...base, answers: 3 })?.answers).toBe(3);
    expect(normalizeMemoryRound({ ...base })?.answers).toBe(0);
    expect(normalizeMemoryRound({ ...base, answers: -2 })?.answers).toBe(0);
    expect(normalizeMemoryRound({ ...base, answers: "2" })?.answers).toBe(0);
  });

  it("补卡 / 剪枝都不会把答数弄丢", () => {
    const round = markMemoryRoundAnswered(createMemoryRound(["a", "b"], 2)!);
    expect(addMemoryRoundCards(round, ["c"]).answers).toBe(1);
    expect(pruneMemoryRound(round, () => true)?.answers).toBe(1);
    expect(migrateLegacyMemoryRound({ activePoolIds: ["a"] })?.answers).toBe(0);
  });
});

describe("记忆模式：学习队列冷却与加权选题", () => {
  it("冷却值按 poolSize - 1 > 3 > floor(roundTarget * 0.3) 钳制", () => {
    expect(learningCooldown(1, 5)).toBe(0);
    expect(learningCooldown(2, 5)).toBe(1);
    expect(learningCooldown(3, 5)).toBe(2);
    expect(learningCooldown(4, 5)).toBe(3);
    expect(learningCooldown(5, 5)).toBe(3);
    expect(learningCooldown(10, 10)).toBe(3);
    expect(learningCooldown(20, 20)).toBe(6);
  });

  it("5 题池（cooldown = 3）排除队尾 3 题，仅在队首 2 题间按二次权重选择", () => {
    const queue = ["a", "b", "c", "d", "e"];
    // random=0 → 命中队首 a（权重 1.0 / 1.25）
    expect(pickNextLearningQueue(queue, 5, () => 0)).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
    // random=0.95 → 命中 b（权重 0.25 / 1.25），其余保持从旧到新顺序
    expect(pickNextLearningQueue(queue, 5, () => 0.95)).toEqual([
      "b",
      "a",
      "c",
      "d",
      "e",
    ]);
  });

  it("2 题池（cooldown = 1）始终避开刚刷过的队尾题", () => {
    expect(pickNextLearningQueue(["a", "b"], 5, () => 0.99)).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("记忆模式：学习轮与 roundTarget / 题库动态对齐（reconcileMemoryRound）", () => {
  const qs = (ids: string[]) => ids.map((id) => ({ id }));

  it("题库扩容后，原先被收敛成 0/1 的旧学习轮自动升回 roundTarget 并补齐新卡", () => {
    const stuckRound = {
      goal: 1,
      cardIds: ["I-2-6"],
      masteredIds: [],
      answers: 1,
    };
    const res = reconcileMemoryRound({
      round: stuckRound,
      questions: qs(["I-2-5", "I-2-6", "I-2-7", "I-2-8", "I-2-9"]),
      progress: {
        "I-2-5": {
          state: "reviewing",
          level: 2,
          streak: 0,
          nextDue: 1,
          lapses: 0,
        },
        "I-2-6": {
          state: "learning",
          level: 0,
          streak: 0,
          nextDue: 0,
          lapses: 0,
          fuzzy: true,
        },
        "I-2-7": {
          state: "reviewing",
          level: 1,
          streak: 0,
          nextDue: 1,
          lapses: 0,
        },
      },
      roundTarget: 3,
      lockRoundPool: false,
      selectionMode: "sequential",
    });

    expect(res.completed).toBe(false);
    expect(res.round).toEqual({
      goal: 3,
      cardIds: ["I-2-6", "I-2-8", "I-2-9"],
      masteredIds: [],
      answers: 1,
    });
    expect(res.addedIds).toEqual(["I-2-8", "I-2-9"]);
  });

  it("已掌握 2 题且还剩 1 题时保持 2 / 3，不会塌缩成 0 / 1", () => {
    const round = {
      goal: 3,
      cardIds: ["a", "b", "c"],
      masteredIds: ["a", "b"],
      answers: 6,
    };
    const res = reconcileMemoryRound({
      round,
      questions: qs(["a", "b", "c"]),
      progress: {
        a: { state: "reviewing", level: 1, streak: 0, nextDue: 1, lapses: 0 },
        b: { state: "reviewing", level: 1, streak: 0, nextDue: 1, lapses: 0 },
        c: { state: "learning", level: 0, streak: 1, nextDue: 0, lapses: 0 },
      },
      roundTarget: 3,
      lockRoundPool: false,
      selectionMode: "sequential",
    });

    expect(res.completed).toBe(false);
    expect(res.round).toEqual(round);
    expect(res.addedIds).toEqual([]);
  });

  it("调小 roundTarget 使已掌握数立即达标时标记 completed", () => {
    const round = {
      goal: 5,
      cardIds: ["a", "b", "c", "d", "e"],
      masteredIds: ["a", "b", "c"],
      answers: 9,
    };
    const res = reconcileMemoryRound({
      round,
      questions: qs(["a", "b", "c", "d", "e"]),
      progress: {
        a: { state: "reviewing", level: 1, streak: 0, nextDue: 1, lapses: 0 },
        b: { state: "reviewing", level: 1, streak: 0, nextDue: 1, lapses: 0 },
        c: { state: "reviewing", level: 1, streak: 0, nextDue: 1, lapses: 0 },
      },
      roundTarget: 3,
      lockRoundPool: false,
      selectionMode: "sequential",
    });

    expect(res.completed).toBe(true);
    expect(res.round).toBeNull();
  });

  it("锁定本轮池（lockRoundPool=true）已掌握 1/3 时不额外补卡", () => {
    const round = {
      goal: 3,
      cardIds: ["a", "b", "c"],
      masteredIds: ["a"],
      answers: 3,
    };
    const res = reconcileMemoryRound({
      round,
      questions: qs(["a", "b", "c", "d", "e"]),
      progress: {
        a: { state: "reviewing", level: 1, streak: 0, nextDue: 1, lapses: 0 },
      },
      roundTarget: 3,
      lockRoundPool: true,
      selectionMode: "sequential",
    });

    expect(res.completed).toBe(false);
    expect(res.round).toEqual(round);
    expect(res.addedIds).toEqual([]);
  });

  it("pendingSettleId 保护已转 reviewing 但尚未点下一题结算的当前卡不被剪枝", () => {
    // 单卡轮刚答完「知道」达标：progress.a 已变 reviewing，但尚未写入 round.masteredIds
    const singleRound = {
      goal: 1,
      cardIds: ["a"],
      masteredIds: [],
      answers: 1,
    };
    const resSingle = reconcileMemoryRound({
      round: singleRound,
      questions: qs(["a"]),
      progress: {
        a: { state: "reviewing", level: 1, streak: 0, nextDue: 1, lapses: 0 },
      },
      roundTarget: 5,
      lockRoundPool: false,
      selectionMode: "sequential",
      pendingSettleId: "a",
    });

    expect(resSingle.completed).toBe(false);
    expect(resSingle.round).toEqual(singleRound);
    expect(resSingle.addedIds).toEqual([]);

    // 多卡轮中 a 待结算：保留 a 且不提前补入多余新卡
    const multiRound = {
      goal: 2,
      cardIds: ["a", "b"],
      masteredIds: [],
      answers: 1,
    };
    const resMulti = reconcileMemoryRound({
      round: multiRound,
      questions: qs(["a", "b", "c"]),
      progress: {
        a: { state: "reviewing", level: 1, streak: 0, nextDue: 1, lapses: 0 },
      },
      roundTarget: 2,
      lockRoundPool: false,
      selectionMode: "sequential",
      pendingSettleId: "a",
    });

    expect(resMulti.completed).toBe(false);
    expect(resMulti.round).toEqual(multiRound);
    expect(resMulti.addedIds).toEqual([]);
  });
});
