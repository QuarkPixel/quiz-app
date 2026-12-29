// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { flushSync } from "svelte";
import { MemorySession } from "@/features/memory/MemorySession.svelte";
import {
  addDays,
  createLearningProgress,
  createReviewProgress,
  studyDay,
} from "@/features/memory/algorithm";
import { createDefaultMemorySettings } from "@/features/memory/settings";

import { dayKeyOf, addDayKeys } from "@/features/memory/day";
import {
  createLearningSession,
  createReviewSession,
} from "@/features/memory/session";
import { appSound } from "@/sound";

import { loadStoredState, saveState } from "@/store";

import { STORAGE_PREFIX_STATE } from "@/config";
import { exportProgress } from "@/features/importExport";

import { globalSettingsStore } from "@/features/globalSettings.svelte";

import {
  BASE_TIME,
  answer,
  dueCard,
  emptyState,
  makeBank,
  makeSession,
  mq,
} from "./helpers/memorySessionHelper";

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
});

const clipboard = vi.hoisted(() => ({ text: "" }));
vi.mock("clipboard-polyfill", () => ({
  writeText: vi.fn(async (text: string) => {
    clipboard.text = text;
  }),
  readText: vi.fn(async () => clipboard.text),
}));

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
    // a、b 均已进入进行中的学习轮且尚未学会，均归类为「学习中」
    expect(reloaded.learningCount).toBe(2);
    expect(reloaded.newCount).toBe(0);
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
    // 加一天之后 now 立刻往后走一个学习日（不按 86_400_000ms 硬算，避免 23 小时 DST 日与 CI 抖动误报）
    expect(dayKeyOf(session.now)).toBe(addDayKeys(dayKeyOf(before), 1));

    // 回到第 0 天：now 退回原学习日
    session.debugResetDays();
    expect(dayKeyOf(session.now)).toBe(dayKeyOf(before));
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
    // 给足 12 张卡，确保无论池内随机抽题顺带练会几张（最多 4 张），剩余可学卡仍 >= 5
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"];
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
    expect(resumed.appState.activePool.map((i) => i.id).sort()).toEqual(
      [...poolBefore].sort(),
    );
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
    localStorage.setItem(
      `${STORAGE_PREFIX_STATE}${hash}`,
      JSON.stringify({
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
      }),
    );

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
            nextDue: studyDay(BASE_TIME),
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
    const now = addDays(studyDay(BASE_TIME), 1) + 6 * 60 * 60_000;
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

    const now = addDays(studyDay(BASE_TIME), 1) + 6 * 60 * 60_000;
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
    const contentHash = "1111abcdef123456";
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
      contentHash,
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
    const contentHash = "2222abcdef123456";
    const ids = ["a", "b"];
    clipboard.text = await exportProgress(
      {
        ...emptyState(),
        memory: {
          progress: { a: mastered, b: createReviewProgress(BASE_TIME) },
          settings: createDefaultMemorySettings(),
        },
      },
      contentHash,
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

    const now = addDays(studyDay(BASE_TIME), 1) + 6 * 60 * 60_000;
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
      addDays(studyDay(BASE_TIME), 2),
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
    const dayAfterBase = addDays(studyDay(BASE_TIME), 1) + 6 * 60 * 60_000;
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
    expect(loadStoredState(hash).memory?.sessions?.review?.targets).toEqual({});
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

describe("reloadFromStorage：外部同步/导入立即更新当前轮", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("复习中：远端已做到下一题 → 重读后屏上立刻切到下一题并同步计数", () => {
    const hash = "memory_reload_review_next";
    const today = dayKeyOf(BASE_TIME);
    const dueYesterday = addDays(studyDay(BASE_TIME), -1);
    const dueTomorrow = addDays(studyDay(BASE_TIME), 1);

    // 初始盘上：a、b 两张卡今天到期
    localStorage.setItem(
      STORAGE_PREFIX_STATE + hash,
      JSON.stringify({
        ...emptyState(),
        memory: {
          progress: {
            a: {
              ...createReviewProgress(BASE_TIME),
              level: 2,
              nextDue: dueYesterday,
              rev: 1,
            },
            b: {
              ...createReviewProgress(BASE_TIME),
              level: 2,
              nextDue: dueYesterday,
              rev: 1,
            },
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
            a: {
              ...createReviewProgress(BASE_TIME),
              nextDue: dueTomorrow,
              rev: 2,
            },
            b: {
              ...createReviewProgress(BASE_TIME),
              level: 2,
              nextDue: dueYesterday,
              rev: 1,
            },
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
    const dueYesterday = addDays(studyDay(BASE_TIME), -1);
    const dueTomorrow = addDays(studyDay(BASE_TIME), 1);
    const toasts: string[] = [];

    localStorage.setItem(
      STORAGE_PREFIX_STATE + hash,
      JSON.stringify({
        ...emptyState(),
        memory: {
          progress: {
            a: {
              ...createReviewProgress(BASE_TIME),
              nextDue: dueYesterday,
              rev: 1,
            },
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
            a: {
              ...createReviewProgress(BASE_TIME),
              nextDue: dueTomorrow,
              rev: 2,
            },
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

  it("复习中存在明日可提前均衡卡：远端已完成今日复习 → 重读按云端已占槽位排班并立刻退出回首页", () => {
    const hash = "memory_reload_review_done_with_tomorrow_cards";
    const today = dayKeyOf(BASE_TIME);
    const todayStart = studyDay(BASE_TIME);
    const dueYesterday = addDays(todayStart, -1);
    const dueTomorrow = addDays(todayStart, 1);
    const dueIn4Days = addDays(todayStart, 4);
    const lastReview3DaysAgo = addDays(todayStart, -3);
    const toasts: string[] = [];

    const todayCards = ["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"];
    const tomorrowCards = ["b1", "b2", "b3", "b4"];
    const allIds = [...todayCards, ...tomorrowCards];

    const tomorrowProgress = Object.fromEntries(
      tomorrowCards.map((id) => [
        id,
        {
          ...createReviewProgress(BASE_TIME),
          level: 3,
          stability: 4,
          lastReview: lastReview3DaysAgo,
          nextDue: dueTomorrow,
          rev: 1,
        },
      ]),
    );

    // 初始盘上：todayCards 今天到期，tomorrowCards 明天到期（均衡窗口包含今天）
    localStorage.setItem(
      STORAGE_PREFIX_STATE + hash,
      JSON.stringify({
        ...emptyState(),
        memory: {
          progress: {
            ...Object.fromEntries(
              todayCards.map((id) => [
                id,
                {
                  ...createReviewProgress(BASE_TIME),
                  nextDue: dueYesterday,
                  rev: 1,
                },
              ]),
            ),
            ...tomorrowProgress,
          },
          settings: createDefaultMemorySettings(),
        },
      }),
    );

    // 本机进入复习界面，尚未答完任何一题（live.reviewed 为空）
    const session = makeSession(allIds, {
      hash,
      toast: (title) => toasts.push(title),
    });
    session.startReview();
    expect(session.run).toBe("reviewing");
    expect(session.reviewDoneCount).toBe(0);

    // 模拟用户选择「保留云端」：云端已完成今日全部 8 道复习，明日 4 道仍在明天
    localStorage.setItem(
      STORAGE_PREFIX_STATE + hash,
      JSON.stringify({
        ...emptyState(),
        memory: {
          progress: {
            ...Object.fromEntries(
              todayCards.map((id) => [
                id,
                {
                  ...createReviewProgress(BASE_TIME),
                  level: 3,
                  stability: 4,
                  lastReview: BASE_TIME,
                  nextDue: dueIn4Days,
                  rev: 2,
                },
              ]),
            ),
            ...tomorrowProgress,
          },
          settings: createDefaultMemorySettings(),
          sessions: {
            review: createReviewSession({
              day: today,
              queue: [],
              currentId: null,
              doneIds: todayCards,
              touchedIds: todayCards,
              rev: 2,
            }),
          },
        },
      }),
    );

    session.reloadFromStorage();
    expect(session.run).toBe("idle");
    expect(session.currentQuestion).toBeNull();
    expect(session.reviewableCount).toBe(0);
    expect(toasts).toContain("本轮复习完成");
  });

  it("学习中停在答案页：远端已学完本卡并切到下一卡 → 重读不把旧答案页卡误当待结算保留在池中", () => {
    const hash = "memory_reload_learning_stale_answered";
    const today = dayKeyOf(BASE_TIME);
    const dueTomorrow = addDays(studyDay(BASE_TIME), 1);

    const session = makeSession(["a", "b"], { hash });
    session.startLearning();
    const firstId = session.currentQuestion!.id;
    const secondId = firstId === "a" ? "b" : "a";
    session.pick("know");
    expect(session.showResult).toBe(true);

    // 模拟云端：firstId 已学完进入 reviewing 且已记入 masteredIds，当前停在 secondId 的题干页
    localStorage.setItem(
      STORAGE_PREFIX_STATE + hash,
      JSON.stringify({
        ...emptyState(),
        memory: {
          progress: {
            [firstId]: {
              ...createReviewProgress(BASE_TIME),
              nextDue: dueTomorrow,
              rev: 2,
            },
          },
          settings: createDefaultMemorySettings(),
          sessions: {
            learning: createLearningSession({
              day: today,
              round: {
                goal: 2,
                cardIds: [firstId, secondId],
                masteredIds: [firstId],
                answers: 3,
              },
              queue: [secondId],
              currentId: secondId,
              answered: false,
              rev: 2,
            }),
          },
        },
      }),
    );

    session.reloadFromStorage();
    expect(session.run).toBe("learning");
    expect(session.currentQuestion?.id).toBe(secondId);
    expect(session.showResult).toBe(false);
    expect(session.appState.activePool.map((item) => item.id)).toEqual([
      secondId,
    ]);
  });

  it("学习中：远端已学完本轮 → 重读后立刻收尾回首页", () => {
    const hash = "memory_reload_learning_done";
    const today = dayKeyOf(BASE_TIME);
    const dueTomorrow = addDays(studyDay(BASE_TIME), 1);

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
            a: {
              ...createReviewProgress(BASE_TIME),
              nextDue: dueTomorrow,
              rev: 2,
            },
            b: {
              ...createReviewProgress(BASE_TIME),
              nextDue: dueTomorrow,
              rev: 2,
            },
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

  it("学习中：远端清空进度（state 为空且今日未学完）→ 重读退出回首页且不误报「本轮学习已完成」", () => {
    const hash = "memory_reload_learning_reset";
    const toasts: string[] = [];

    const session = makeSession(["a", "b"], {
      hash,
      toast: (title) => toasts.push(title),
    });
    session.startLearning();
    expect(session.run).toBe("learning");

    // 模拟远端重置进度（盘上 state 被移除）
    localStorage.removeItem(STORAGE_PREFIX_STATE + hash);

    session.reloadFromStorage();
    expect(session.run).toBe("idle");
    expect(session.currentQuestion).toBeNull();
    expect(session.hasOngoingRound).toBe(false);
    expect(toasts).toContain("已退出当前学习轮");
    expect(toasts).not.toContain("本轮学习已完成");
  });

  it("同步拉取新增题目与进度时，reloadFromStorage 先读盘上最新题表不裁进度，随后 updateBank 不重复写盘", () => {
    const hash = "memory_reload_sync_add_q";
    const session = makeSession(["a"], { hash });

    const nextQuestions = [
      { id: "a", type: "memory" as const, question: "问 a", answer: "答 a" },
      { id: "b", type: "memory" as const, question: "问 b", answer: "答 b" },
    ];
    localStorage.setItem(
      `quiz_app_questions_${hash}`,
      JSON.stringify(nextQuestions),
    );
    localStorage.setItem(
      STORAGE_PREFIX_STATE + hash,
      JSON.stringify({
        ...emptyState(),
        memory: {
          progress: {
            b: { ...createReviewProgress(BASE_TIME), rev: 7 },
          },
          settings: createDefaultMemorySettings(),
        },
      }),
    );

    // 模拟 storageBus 先同步触发 reloadFromStorage，此时 updateBank 还没跑
    session.reloadFromStorage();
    expect(session.progress["b"]?.state).toBe("reviewing");

    // 紧接着微任务触发 updateBank（同一批题目新引用）：不该覆盖写盘
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    session.updateBank({
      id: hash,
      name: "测试记忆库",
      mode: "memory",
      questions: nextQuestions.map((q) => ({ ...q })),
    });
    expect(setItemSpy).not.toHaveBeenCalled();
    setItemSpy.mockRestore();
  });

  it("BankStore 刷新生成同内容的新题表引用时，MemorySession.updateBank 不触发写盘也不递增 rev（防同步乒乓）", () => {
    const hash = "memory_no_pingpong_hash";
    const session = makeSession(["a", "b"], { hash });
    session.startLearning();
    answer(session, false);
    session.exitSession();

    const revBefore = loadStoredState(hash).memory?.sessions?.learning?.rev;
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    session.updateBank({
      id: hash,
      name: "测试记忆库",
      mode: "memory",
      questions: session.questions.map((q) => ({ ...q })),
    });

    expect(setItemSpy).not.toHaveBeenCalled();
    expect(loadStoredState(hash).memory?.sessions?.learning?.rev).toBe(
      revBefore,
    );
    setItemSpy.mockRestore();
  });

  it("复习态下在总览标熟凑满暂停的学习轮：关闭学习轮并记 learnedDay，同时不影响当前复习流", () => {
    const hash = "memory_master_during_review_closes_round";
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {
          r1: {
            ...createReviewProgress(BASE_TIME),
            nextDue: studyDay(BASE_TIME),
          },
          r2: {
            ...createReviewProgress(BASE_TIME),
            nextDue: studyDay(BASE_TIME),
          },
          a: {
            ...createReviewProgress(BASE_TIME),
            nextDue: addDays(studyDay(BASE_TIME), 2),
          },
        },
        settings: { ...createDefaultMemorySettings(), roundTarget: 2 },
        sessions: {
          learning: {
            id: "l1",
            day: dayKeyOf(BASE_TIME),
            round: {
              goal: 2,
              cardIds: ["a", "b", "c"],
              masteredIds: ["a"],
              answers: 3,
            },
            queue: ["b", "c"],
            currentId: "b",
            answered: false,
            rev: 1,
          },
        },
      },
    });

    const session = makeSession(["r1", "r2", "a", "b", "c"], { hash });
    session.startReview();
    expect(session.run).toBe("reviewing");

    // 标熟 b，令暂停的学习轮凑满 2 / 2
    session.masterQuestions(["b"]);

    expect(session.run).toBe("reviewing");
    expect(session.round).toBeNull();
    expect(session.hasOngoingRound).toBe(false);
    expect(session.learnedToday).toBe(true);
    expect(loadStoredState(hash).memory?.sessions?.learning).toBeUndefined();
  });

  it("parseImportedProgress 拒绝跨模式的进度备份（防止刷题/记忆互导静默清空或污染存档）", async () => {
    const { exportProgress } = await import("@/features/importExport");
    const { parseImportedProgress } =
      await import("@/features/quiz/progressActions");
    const questions = [
      { id: "q1", type: "memory" as const, question: "问 1", answer: "答 1" },
    ];
    const quizHash = "aaaa000011112222";
    const memoryHash = "bbbb000011112222";
    const quizBackup = await exportProgress(emptyState(), quizHash, questions);
    const memoryBackup = await exportProgress(
      {
        ...emptyState(),
        memory: { progress: {}, settings: createDefaultMemorySettings() },
      },
      memoryHash,
      questions,
    );

    // 刷题备份导入记忆库：拒绝
    const quizIntoMemory = await parseImportedProgress(
      quizBackup,
      quizHash,
      questions,
      "memory",
    );
    expect(quizIntoMemory.ok).toBe(false);
    if (!quizIntoMemory.ok) {
      expect(quizIntoMemory.error).toMatch(/属于刷题模式/);
    }

    // 记忆备份导入刷题库：拒绝
    const memoryIntoQuiz = await parseImportedProgress(
      memoryBackup,
      memoryHash,
      questions,
      "quiz",
    );
    expect(memoryIntoQuiz.ok).toBe(false);
    if (!memoryIntoQuiz.ok) {
      expect(memoryIntoQuiz.error).toMatch(/属于记忆模式/);
    }
  });

  it("复习中触发跨天 reloadFromStorage：同步更新 savedSessions 为今日会话，继续作答后刷新不丢进度", () => {
    const hash = "memory_reload_review_cross_day";
    const today = dayKeyOf(BASE_TIME);
    const yesterday = addDayKeys(today, -1);
    const dueYesterday = addDays(studyDay(BASE_TIME), -1);

    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {
          a: {
            ...createReviewProgress(BASE_TIME),
            nextDue: dueYesterday,
            rev: 1,
          },
          b: {
            ...createReviewProgress(BASE_TIME),
            nextDue: dueYesterday,
            rev: 1,
          },
        },
        settings: createDefaultMemorySettings(),
      },
    });

    const session = makeSession(["a", "b"], { hash });
    session.startReview();
    expect(session.run).toBe("reviewing");

    // 模拟外部落盘了昨天的旧复习会话（例如远端快照停留在昨天）
    localStorage.setItem(
      STORAGE_PREFIX_STATE + hash,
      JSON.stringify({
        ...emptyState(),
        memory: {
          progress: {
            a: {
              ...createReviewProgress(BASE_TIME),
              nextDue: dueYesterday,
              rev: 2,
            },
            b: {
              ...createReviewProgress(BASE_TIME),
              nextDue: dueYesterday,
              rev: 2,
            },
          },
          settings: createDefaultMemorySettings(),
          sessions: {
            review: createReviewSession({
              day: yesterday,
              queue: ["a", "b"],
              currentId: "a",
              doneIds: ["old"],
              touchedIds: ["old"],
              rev: 3,
            }),
          },
        },
      }),
    );

    session.reloadFromStorage();
    expect(session.run).toBe("reviewing");
    expect(session.reviewDoneCount).toBe(0);

    // 复习完成一道卡并退出：盘上必须记录今天的 day，刷新后进度保留
    const firstId = session.currentQuestion!.id;
    answer(session, true);
    expect(session.reviewDoneCount).toBe(1);
    session.exitSession();

    const storedReview = loadStoredState(hash).memory?.sessions?.review;
    expect(storedReview?.day).toBe(today);
    expect(storedReview?.doneIds).toEqual([firstId]);

    const resumed = makeSession(["a", "b"], { hash });
    expect(resumed.reviewDoneCount).toBe(1);
  });

  it("学习态总览重学本轮卡片：队列与轮内剩余卡片保持同步，重学卡片可继续在本轮学完", () => {
    const hash = "memory_learning_unmaster_queue_sync";
    const session = makeSession(["a", "b"], { hash });
    session.updateBankSettings({
      selectionMode: "sequential",
      correctStreakToMaster: 1,
    });
    session.updateMemorySettings({ roundTarget: 2, lockRoundPool: true });
    session.startLearning();

    // 先把第一张卡（a）在本轮里练会，使 a 进入 round.masteredIds
    const firstId = session.currentQuestion!.id;
    const secondId = firstId === "a" ? "b" : "a";
    answer(session, true);
    expect(session.run).toBe("learning");
    expect(session.round?.masteredIds).toEqual([firstId]);
    expect(session.currentQuestion?.id).toBe(secondId);

    // 在学习态下将已掌握的 firstId 重学：必须重新进入本轮队列
    session.unmasterQuestion(firstId);
    expect(session.round?.masteredIds).toEqual([]);
    expect(loadStoredState(hash).memory?.sessions?.learning?.queue).toContain(
      firstId,
    );

    // 继续答完当前卡（secondId），队列不能提前结束，必须接着出 firstId
    answer(session, true);
    expect(session.run).toBe("learning");
    expect(session.currentQuestion?.id).toBe(firstId);
  });

  it("复习态唯一到期卡被删除或重学导致 0 道已复习时收尾：不播完成音、不庆祝 0 道卡片", () => {
    const hash = "memory_review_finish_zero_toast";
    const dueYesterday = addDays(studyDay(BASE_TIME), -1);
    const toasts: { title: string; description?: string; variant?: string }[] =
      [];
    const playSpy = vi.spyOn(appSound, "play").mockImplementation(() => false);

    try {
      // 场景 1：唯一到期卡在总览里被重学
      saveState(hash, {
        ...emptyState(),
        memory: {
          progress: {
            a: {
              ...createReviewProgress(BASE_TIME),
              nextDue: dueYesterday,
              rev: 1,
            },
          },
          settings: createDefaultMemorySettings(),
        },
      });
      const session = makeSession(["a"], {
        hash,
        toast: (title, description, variant) =>
          toasts.push({ title, description, variant }),
      });
      session.startReview();
      expect(session.run).toBe("reviewing");
      playSpy.mockClear();

      session.unmasterQuestion("a");
      expect(session.run).toBe("idle");
      expect(toasts).toEqual([
        {
          title: "今天没有需要复习的题目",
          description: undefined,
          variant: undefined,
        },
      ]);
      expect(playSpy).not.toHaveBeenCalledWith("round-complete");

      // 场景 2：唯一到期卡在题库编辑中被删除
      toasts.length = 0;
      saveState(hash, {
        ...emptyState(),
        memory: {
          progress: {
            a: {
              ...createReviewProgress(BASE_TIME),
              nextDue: dueYesterday,
              rev: 2,
            },
          },
          settings: createDefaultMemorySettings(),
        },
      });
      const session2 = makeSession(["a", "b"], {
        hash,
        toast: (title, description, variant) =>
          toasts.push({ title, description, variant }),
      });
      session2.startReview();
      expect(session2.run).toBe("reviewing");
      playSpy.mockClear();

      session2.updateBank(makeBank(["b"], hash));
      expect(session2.run).toBe("idle");
      expect(toasts).toEqual([
        {
          title: "今天没有需要复习的题目",
          description: undefined,
          variant: undefined,
        },
      ]);
      expect(playSpy).not.toHaveBeenCalledWith("round-complete");
    } finally {
      playSpy.mockRestore();
    }
  });

  it("学习态达标停在答案页后刷新续学：保留待结算卡、结算完成整轮并记录 learnedDay", () => {
    const hash = "memory_pending_settle_single_card_refresh";
    const session = makeSession(["a"], { hash });
    session.updateBankSettings({
      selectionMode: "sequential",
      correctStreakToMaster: 1,
    });
    session.updateMemorySettings({ roundTarget: 1 });
    session.startLearning();

    // 点「知道」达标，停在答案页（未点下一题）
    session.pick("know");
    expect(session.showResult).toBe(true);
    expect(session.progress.a?.state).toBe("reviewing");

    // 模拟刷新页面后重新挂载会话并续学
    const resumed = makeSession(["a"], { hash });
    expect(resumed.hasOngoingRound).toBe(true);
    resumed.startLearning();

    // 恢复时自动结算 a，整轮完成并写入 learnedDay
    expect(resumed.run).toBe("idle");
    expect(resumed.round).toBeNull();
    expect(resumed.learnedToday).toBe(true);
    expect(loadStoredState(hash).memory?.learnedDay).toBe(dayKeyOf(BASE_TIME));
    expect(loadStoredState(hash).memory?.sessions?.learning).toBeUndefined();
  });

  it("学习态达标停在答案页时修改 roundTarget 或更新题库：不误删当前卡，点下一题正常结算并出下一张卡", () => {
    const hash = "memory_pending_settle_settings_change";
    const session = makeSession(["a", "b", "c"], { hash });
    session.updateBankSettings({
      selectionMode: "sequential",
      correctStreakToMaster: 1,
    });
    session.updateMemorySettings({ roundTarget: 2, lockRoundPool: true });
    session.startLearning();

    const firstId = session.currentQuestion!.id;
    const secondId = firstId === "a" ? "b" : "a";
    session.pick("know");
    expect(session.showResult).toBe(true);
    expect(session.progress[firstId]?.state).toBe("reviewing");

    // 在答案页上调整 roundTarget（触发 reconcileActiveRound + syncPoolToRound）
    session.updateMemorySettings({ roundTarget: 3 });
    expect(session.round?.cardIds).toContain(firstId);

    // 点「下一题」结算：必须记入 firstId 为已掌握，且不能误丢第二张卡
    session.advanceQuestionFlow();
    expect(session.round?.masteredIds).toEqual([firstId]);
    expect(session.run).toBe("learning");
    expect(session.currentQuestion?.id).toBe(secondId);
  });

  it("reloadFromStorage 恢复停在答案页的学习/复习会话：在内存中完成结算且不反写盘触发同步脏标", () => {
    // 1) 学习态：盘上写入最后一张卡已达标停在答案页
    const learnHash = "memory_reload_settle_learning_persists";
    const learnSession = makeSession(["a"], { hash: learnHash });
    learnSession.updateBankSettings({ correctStreakToMaster: 1 });
    learnSession.updateMemorySettings({ roundTarget: 1 });
    learnSession.startLearning();

    const learnDiskPayload = JSON.stringify({
      ...emptyState(),
      settings: { ...emptyState().settings, correctStreakToMaster: 1 },
      memory: {
        progress: { a: createReviewProgress(BASE_TIME) },
        settings: { ...createDefaultMemorySettings(), roundTarget: 1 },
        sessions: {
          learning: {
            id: "l-settle",
            day: dayKeyOf(BASE_TIME),
            round: { goal: 1, cardIds: ["a"], masteredIds: [], answers: 1 },
            queue: ["a"],
            currentId: "a",
            answered: true,
            rev: 2,
          },
        },
      },
    });
    localStorage.setItem(STORAGE_PREFIX_STATE + learnHash, learnDiskPayload);

    learnSession.reloadFromStorage();
    expect(learnSession.run).toBe("idle");
    expect(learnSession.learnedToday).toBe(true);
    // 重读必须保持只读，不篡改刚拉取的云端快照，避免标脏并回传冲突
    expect(localStorage.getItem(STORAGE_PREFIX_STATE + learnHash)).toBe(
      learnDiskPayload,
    );

    // 2) 复习态：盘上写入最后一张卡已答对停在答案页
    const reviewHash = "memory_reload_settle_review_persists";
    const dueYesterday = addDays(studyDay(BASE_TIME), -1);
    saveState(reviewHash, {
      ...emptyState(),
      memory: {
        progress: {
          a: {
            ...createReviewProgress(BASE_TIME),
            nextDue: dueYesterday,
            rev: 1,
          },
        },
        settings: createDefaultMemorySettings(),
      },
    });
    const reviewSession = makeSession(["a"], { hash: reviewHash });
    reviewSession.startReview();

    const reviewDiskPayload = JSON.stringify({
      ...emptyState(),
      memory: {
        progress: {
          a: {
            ...createReviewProgress(BASE_TIME),
            nextDue: dueYesterday,
            rev: 1,
          },
        },
        settings: createDefaultMemorySettings(),
        sessions: {
          review: createReviewSession({
            day: dayKeyOf(BASE_TIME),
            queue: ["a"],
            currentId: "a",
            answered: true,
            doneIds: [],
            touchedIds: ["a"],
            targets: {},
            failed: [],
            streaks: { a: 1 },
            rev: 3,
          }),
        },
      },
    });
    localStorage.setItem(STORAGE_PREFIX_STATE + reviewHash, reviewDiskPayload);

    reviewSession.reloadFromStorage();
    expect(reviewSession.run).toBe("idle");
    expect(reviewSession.reviewDoneCount).toBe(1);
    expect(localStorage.getItem(STORAGE_PREFIX_STATE + reviewHash)).toBe(
      reviewDiskPayload,
    );
  });

  it("复习态中在总览重学今日已过关的卡片：实时 reviewed / touched 同步清理，落盘后不再复活", () => {
    const hash = "memory_unmaster_clears_live_reviewed_touched";
    const dueYesterday = addDays(studyDay(BASE_TIME), -1);
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: {
          a: {
            ...createReviewProgress(BASE_TIME),
            nextDue: dueYesterday,
            rev: 1,
          },
          b: {
            ...createReviewProgress(BASE_TIME),
            nextDue: dueYesterday,
            rev: 1,
          },
        },
        settings: createDefaultMemorySettings(),
      },
    });

    const session = makeSession(["a", "b"], { hash });
    session.startReview();
    const firstId = session.currentQuestion!.id;
    answer(session, true);
    expect(session.reviewedIds).toContain(firstId);
    expect(session.touchedCount).toBe(1);

    // 仍在复习态下把刚复习完的 firstId 重学
    session.unmasterQuestion(firstId);

    expect(session.reviewedIds).not.toContain(firstId);
    expect(session.touchedCount).toBe(0);
    const storedReview = loadStoredState(hash).memory?.sessions?.review;
    expect(storedReview?.doneIds ?? []).not.toContain(firstId);
    expect(storedReview?.touchedIds ?? []).not.toContain(firstId);
  });
});
