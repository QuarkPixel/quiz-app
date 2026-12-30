// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { flushSync } from "svelte";
import { MemorySession } from "@/features/memory/MemorySession.svelte";
import {
  addDays,
  createLearningProgress,
  createReviewProgress,
  diffDays,
  studyDay,
} from "@/features/memory/algorithm";
import {
  createDefaultMemorySettings,
  sanitizeMemorySettings,
} from "@/features/memory/settings";

import { dayKeyOf, addDayKeys } from "@/features/memory/day";

import { loadStoredState, saveState } from "@/store";
import { memoryStatusLabel } from "@/features/memory/status";
import { STORAGE_PREFIX_STATE } from "@/config";

import {
  BASE_TIME,
  answer,
  dueCard,
  emptyState,
  makeSession,
  mq,
} from "./helpers/memorySessionHelper";

const clipboard = vi.hoisted(() => ({ text: "" }));
vi.mock("clipboard-polyfill", () => ({
  writeText: vi.fn(async (text: string) => {
    clipboard.text = text;
  }),
  readText: vi.fn(async () => clipboard.text),
}));

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
});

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
    expect([1, 2, 3]).toContain(
      diffDays(studyDay(BASE_TIME), session.progress.a.nextDue),
    );
    expect([1, 2, 3]).toContain(
      diffDays(studyDay(BASE_TIME), session.progress.b.nextDue),
    );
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

  it("答「知道」后发现记错了：可改判成忘记", () => {
    const session = makeSession(["a"]);
    session.startLearning();
    session.selectedAnswers = [1];
    session.submit();
    flushSync();
    expect(session.isCorrect).toBe(true);
    expect(session.progress.a.streak).toBe(1);

    session.changeAnswer("forget");
    flushSync();
    expect(session.isCorrect).toBe(false);
    expect(session.progress.a.streak).toBe(0);
    expect(session.currentStreak).toBe(0);
  });

  it("误点「忘记」后：重复改判「忘记」是空操作，可自由改判回「模糊」或「知道」", () => {
    const session = makeSession(["a"]);
    session.startLearning();
    session.selectedAnswers = [0];
    session.submit();
    flushSync();
    expect(session.isCorrect).toBe(false);
    expect(session.progress.a.lapses).toBe(1);

    // 重复选同一档是空操作，不会叠加 lapses
    session.changeAnswer("forget");
    flushSync();
    expect(session.progress.a.lapses).toBe(1);

    // 改判成模糊：撤销刚才的 lapses，连对仍为 0
    session.changeAnswer("fuzzy");
    flushSync();
    expect(session.answerKind).toBe("fuzzy");
    expect(session.isCorrect).toBe(true);
    expect(session.progress.a.lapses).toBe(0);
    expect(session.progress.a.streak).toBe(0);

    // 改判成知道：连对推进到 1，lapses 仍为 0
    session.changeAnswer("know");
    flushSync();
    expect(session.answerKind).toBe("know");
    expect(session.isCorrect).toBe(true);
    expect(session.progress.a.lapses).toBe(0);
    expect(session.progress.a.streak).toBe(1);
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
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
      "g",
      "h",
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
    expect(sanitizeMemorySettings({ graduateLevel: 5 }).lockRoundPool).toBe(
      false,
    );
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
    // 导出应为版本化压缩信封，内部 hash 为题目内容哈希而非随机题库 ID
    const { hashQuestionsJson } = await import("@/lib/hash");
    const { decodeEnvelope } = await import("@/lib/compressedEnvelope");
    const expectedContentHash = await hashQuestionsJson(
      JSON.stringify(ids.map(mq)),
    );
    const decoded = await decodeEnvelope(clipboard.text);
    expect(decoded).not.toBeNull();
    expect(JSON.parse(decoded!)).toMatchObject({
      kind: "quiz-app-progress",
      hash: expectedContentHash,
    });
    await session.startImport();
    await session.commitImport();

    expect(session.roundMastered).toBe(0);
    expect(session.roundGoal).toBe(0);
    // 下一轮开轮时才重新挑，导入后不该留着上一轮那份
    expect(session.round).toBeNull();
    expect(
      loadStoredState(hash).memory?.sessions?.learning?.round,
    ).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 4. 复习流
// ---------------------------------------------------------------------------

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
          a: {
            ...createReviewProgress(BASE_TIME),
            nextDue: studyDay(BASE_TIME),
          },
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

describe("记忆模式：结束本轮（结束当前轮次并返回首页，保留单题进度）", () => {
  it("学习轮：当前轮次结束、回首页，轮内连对进度保留并落盘", () => {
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

    // 和「返回」一样回首页（不是留在答题区里重开一轮）
    expect(session.run).toBe("idle");
    expect(session.currentQuestion).toBeNull();
    expect(session.roundMastered).toBe(0);
    expect(session.roundGoal).toBe(0);
    // 池子与轮次结束：下次点「学习新的题目」是**新的一轮**
    expect(session.appState.activePool).toEqual([]);
    expect(session.hasOngoingRound).toBe(false);
    // 「学到一半」的进度保留：这张卡仍在「学习中」（连对 1）
    expect(session.progress[answeredId]?.state).toBe("learning");
    expect(session.progress[answeredId]?.streak).toBe(1);
    expect(memoryStatusLabel(session.progress[answeredId])).toBe("学习中");
    // 没学完的一轮不算「今天学过一轮」，首页学习入口该保持高亮
    expect(session.learnedToday).toBe(false);
    // 落盘
    expect(
      loadStoredState(hash).memory?.sessions?.learning?.round,
    ).toBeUndefined();
    expect(loadStoredState(hash).activePool).toEqual([]);
    expect(loadStoredState(hash).memory?.progress?.[answeredId]?.streak).toBe(
      1,
    );
  });

  it("已学会的与学到一半的进度都保留（复习中与学习中均不受影响）", () => {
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

    const learningStreaks = Object.fromEntries(
      learningIds.map((id) => [id, session.progress[id]?.streak]),
    );

    session.endRound();

    // 学出来的那道还是「复习中」，学到一半的卡也保持「学习中」与原连对
    expect(session.progress[reviewingIds[0]]?.state).toBe("reviewing");
    expect(session.reviewingCount).toBe(1);
    for (const id of learningIds) {
      expect(session.progress[id]?.state).toBe("learning");
      expect(session.progress[id]?.streak).toBe(learningStreaks[id]);
      expect(memoryStatusLabel(session.progress[id])).toBe("学习中");
    }
  });

  it("下次点「学习新的题目」重新挑一批卡，并继承学到一半的连对进度", () => {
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
    // 上一轮那张卡保留「学习中」与连对 1，新轮次池子里的条目也从 1 开始
    expect(session.progress[answeredId]?.state).toBe("learning");
    expect(session.progress[answeredId]?.streak).toBe(1);
    expect(
      session.appState.activePool.find((item) => item.id === answeredId)
        ?.consecutiveCorrect,
    ).toBe(1);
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

  it("「返回」与「结束本轮」都回首页，区别只在轮次留不留", () => {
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

  it("结束本轮 → 再点学习 → 立刻退出：保留单题学习进度，但空的新轮次不留", () => {
    const hash = "memory_exit_after_end_round_hash";
    const ids = ["a", "b", "c"];
    const session = makeSession(ids, { hash });

    session.startLearning();
    const answeredId = session.currentQuestion!.id;
    answer(session, true);
    session.endRound();
    // 结束本轮后那张卡保持「学习中」
    expect(session.progress[answeredId]?.state).toBe("learning");
    expect(session.progress[answeredId]?.streak).toBe(1);
    expect(session.newCount).toBe(2);

    session.startLearning();
    session.exitSession();

    expect(localStorage.getItem(stateKey(hash))).not.toBeNull();
    expect(session.hasOngoingRound).toBe(false);
    expect(session.progress[answeredId]?.streak).toBe(1);
    expect(session.newCount).toBe(2);
    expect(session.learnableCount).toBe(3);
  });
});

describe("记忆模式：答案页改判隔离、复习模糊门槛与跨模式进度条隔离", () => {
  it("学习态答案页改判只回退当前卡自身，不覆盖答案页期间对其他卡、设置与题池面板的修改", () => {
    const hash = "memory_change_answer_isolated_learning";
    const session = makeSession(["a", "b", "c"], { hash });
    session.updateBankSettings({
      selectionMode: "sequential",
      correctStreakToMaster: 1,
    });
    session.updateMemorySettings({ roundTarget: 3, lockRoundPool: true });
    session.startLearning();

    const currentId = session.currentQuestion!.id;
    const otherId = ["a", "b", "c"].find((id) => id !== currentId)!;

    // 1) 当前卡评「知道」进入答案页
    session.pick("know");
    expect(session.progress[currentId]?.state).toBe("reviewing");

    // 2) 停在答案页期间：在总览标熟另一张卡、改设置、切题池开关
    session.masterQuestion(otherId);
    session.updateMemorySettings({ targetRetention: 0.85 });
    const prevShowPool = session.appState.ui.showPool;
    session.togglePool();

    // 3) 改判当前卡为「模糊」
    session.changeAnswer("fuzzy");

    expect(session.progress[currentId]?.state).toBe("learning");
    expect(session.progress[currentId]?.fuzzy).toBe(true);
    // 并发修改必须完整保留
    expect(session.progress[otherId]?.state).toBe("mastered");
    expect(session.memorySettings.targetRetention).toBe(0.85);
    expect(session.appState.ui.showPool).toBe(!prevShowPool);
  });

  it("复习态答案页改判只回退当前卡自身，不抹掉期间总览标熟的其他卡", () => {
    const hash = "memory_change_answer_isolated_review";
    const twoDaysAgo = addDays(BASE_TIME, -2);
    const dueYesterday = addDays(studyDay(BASE_TIME), -1);
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {
          a: { ...createReviewProgress(twoDaysAgo), nextDue: dueYesterday },
          b: { ...createReviewProgress(twoDaysAgo), nextDue: dueYesterday },
        },
        settings: createDefaultMemorySettings(),
      },
    });

    const session = makeSession(["a", "b"], { hash });
    session.startReview();
    const currentId = session.currentQuestion!.id;
    const otherId = currentId === "a" ? "b" : "a";

    session.pick("know");
    // 在答案页期间将另一张卡标熟
    session.masterQuestion(otherId);
    expect(session.progress[otherId]?.state).toBe("mastered");
    expect(session.reviewedIds).toContain(otherId);

    // 改判当前卡为「忘记」：只回退 currentId，otherId 的标熟与已复习记录必须保留
    session.changeAnswer("forget");
    expect(session.failedThisRound).toContain(currentId);
    expect(session.progress[otherId]?.state).toBe("mastered");
    expect(session.reviewedIds).toContain(otherId);
  });

  it("复习中途调低连对门槛后点「模糊」：绝不立刻达标过关", () => {
    const hash = "memory_review_fuzzy_after_lowering_streak";
    const dueYesterday = addDays(studyDay(BASE_TIME), -1);
    saveState(hash, {
      ...emptyState(),
      settings: { ...emptyState().settings, correctStreakToMaster: 3 },
      memory: {
        progress: {
          a: { ...createReviewProgress(BASE_TIME), nextDue: dueYesterday },
        },
        settings: createDefaultMemorySettings(),
      },
    });

    const session = makeSession(["a"], { hash });
    session.startReview();
    expect(session.currentQuestion?.id).toBe("a");

    // 1) 忘记 → 本轮目标 3，连对 0
    answer(session, false);
    expect(session.reviewTarget.a).toBe(3);

    // 2) 连对 2 次 → streak = 2 (< 3)
    answer(session, true);
    answer(session, true);
    expect(session.reviewStreak).toBe(2);

    // 3) 中途把连对门槛调低到 2，再点「模糊」
    session.updateBankSettings({ correctStreakToMaster: 2 });
    session.pick("fuzzy");

    // 目标不能被降到 <= 2，点下一题必须继续重学而非过关
    expect(session.reviewTarget.a).toBeGreaterThan(2);
    session.advanceQuestionFlow();
    expect(session.run).toBe("reviewing");
    expect(session.reviewedIds).not.toContain("a");
    expect(session.currentQuestion?.id).toBe("a");
  });

  it("跨模式进度条隔离：复习态答案页不 inflate 暂停学习轮进度，学习态答案页不 inflate 今日复习进度", () => {
    const hash = "memory_cross_mode_settling_progress_isolation";
    const dueYesterday = addDays(studyDay(BASE_TIME), -1);
    saveState(hash, {
      ...emptyState(),
      settings: { ...emptyState().settings, correctStreakToMaster: 1 },
      memory: {
        progress: {
          r1: { ...createReviewProgress(BASE_TIME), nextDue: dueYesterday },
          r2: { ...createReviewProgress(BASE_TIME), nextDue: dueYesterday },
          l1: createReviewProgress(BASE_TIME),
        },
        settings: { ...createDefaultMemorySettings(), roundTarget: 3 },
        sessions: {
          learning: {
            id: "paused-learn",
            day: dayKeyOf(BASE_TIME),
            round: {
              goal: 3,
              cardIds: ["l1", "l2", "l3"],
              masteredIds: ["l1"],
              answers: 1,
            },
            queue: ["l2", "l3"],
            currentId: "l2",
            answered: false,
            rev: 1,
          },
        },
      },
    });

    const session = makeSession(["r1", "r2", "l1", "l2", "l3"], { hash });

    // 复习态停在已过关的答案页：暂停的学习轮 done 仍为 1（不被复习卡 +1）
    session.startReview();
    session.pick("know");
    expect(session.reviewRoundProgress.done).toBe(1);
    expect(session.learningRoundProgress.done).toBe(1);

    // 结算 r1 并退出到首页，再进入学习态
    session.advanceQuestionFlow();
    session.exitSession();

    // 学习态停在已达标的答案页：今日复习 done 仍为 1（不被学习卡 +1）
    session.startLearning();
    session.pick("know");
    expect(session.learningRoundProgress.done).toBe(2);
    expect(session.reviewRoundProgress.done).toBe(1);
  });
});
