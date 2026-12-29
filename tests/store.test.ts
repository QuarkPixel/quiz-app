// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  createDefaultSettings,
  createDefaultUiPreferences,
  createEmptyStoredState,
  isUntouchedStoredState,
  loadDefaultSettings,
  createActivePoolItem,
  loadStoredState,
  saveState,
  resetStoredState,
  removeStoredState,
  filterQuestions,
  computePendingIds,
  buildRuntimeState,
  getActivePoolItem,
  shouldRequeueActivePoolItem,
  stageOf,
} from "@/store";
import {
  ACTIVE_POOL_SIZE,
  CORRECT_STREAK_TO_MASTER,
  CORRECT_STREAK_AFTER_MISTAKE,
} from "@/bankSettings";
import { createDefaultTtsSettings } from "@/tts/settings";
import { STORAGE_PREFIX_STATE, STORAGE_KEY_GENERAL } from "@/config";
import { createDefaultMemorySettings } from "@/features/memory/settings";
import type {
  MemoryQuestion,
  Question,
  QuestionType,
  RuntimeState,
  StoredState,
  ActivePoolItem,
} from "@/types";

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

// ---------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------

function makeQuestion(id: string, type: QuestionType = "judgment"): Question {
  return { id, type, question: `q-${id}`, answer: true };
}

const HASH = "test_hash";

/** 把默认模板写进 general 配置（新布局只有这一个配置键）。 */
function seedDefaultSettings(defaultSettings: unknown): void {
  localStorage.setItem(
    STORAGE_KEY_GENERAL,
    JSON.stringify({ defaultSettings }),
  );
}

function readGeneralDefaultSettings(): unknown {
  const raw = localStorage.getItem(STORAGE_KEY_GENERAL);
  return raw === null ? null : JSON.parse(raw).defaultSettings;
}

// ---------------------------------------------------------------------------
// createDefaultSettings
// ---------------------------------------------------------------------------

describe("createDefaultSettings", () => {
  it("返回的默认值与 config.ts 常量一致", () => {
    const s = createDefaultSettings();
    expect(s.activePoolSize).toBe(ACTIVE_POOL_SIZE);
    expect(s.correctStreakToMaster).toBe(CORRECT_STREAK_TO_MASTER);
    expect(s.correctStreakAfterMistake).toBe(CORRECT_STREAK_AFTER_MISTAKE);
    expect(s.selectionMode).toBe("random");
    expect(s.notifyNewQuestionInPool).toBe(false);
  });

  it("每次返回独立对象", () => {
    const a = createDefaultSettings();
    const b = createDefaultSettings();
    expect(a).not.toBe(b);
    a.activePoolSize = 99;
    expect(b.activePoolSize).toBe(ACTIVE_POOL_SIZE);
  });

  it("不包含全局字段（音效 / 字体）", () => {
    const s = createDefaultSettings();
    expect("soundEnabled" in s).toBe(false);
    expect("soundVolume" in s).toBe(false);
    expect("fontFamily" in s).toBe(false);
    expect(s.autoSubmitOnSelection).toBe(true);
    expect(s.autoNextOnCorrect).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// loadDefaultSettings
// ---------------------------------------------------------------------------

describe("loadDefaultSettings", () => {
  it("默认设置不存在时回落到代码默认值", () => {
    expect(loadDefaultSettings()).toEqual(createDefaultSettings());
  });

  it("读取 general 配置里持久化的默认设置，并用代码默认值补齐缺失字段", () => {
    seedDefaultSettings({
      activePoolSize: 42,
      correctStreakToMaster: 5,
      correctStreakAfterMistake: 8,
      selectionMode: "sequential",
      notifyNewQuestionInPool: true,
    });

    const settings = loadDefaultSettings();

    expect(settings.activePoolSize).toBe(42);
    expect(settings.correctStreakToMaster).toBe(5);
    expect(settings.correctStreakAfterMistake).toBe(8);
    expect(settings.selectionMode).toBe("sequential");
    expect(settings.notifyNewQuestionInPool).toBe(true);
  });

  it("默认设置损坏时不抛错，回落到代码默认值", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    localStorage.setItem(STORAGE_KEY_GENERAL, "{not valid json");

    expect(loadDefaultSettings()).toEqual(createDefaultSettings());
  });

  it("朗读开关不随默认偏好模板扩散到其他题库（始终默认关闭）", () => {
    seedDefaultSettings({
      tts: { enabled: true, language: "en", autoRead: true },
    });

    const settings = loadDefaultSettings();
    expect(settings.tts.enabled).toBe(false);

    // 写入默认模板时同样剥离按题库朗读开关，避免跨题库泄漏
    const custom = createDefaultSettings();
    custom.tts = { enabled: true, language: "en", autoRead: false };
    saveState(
      "tts_default_guard",
      {
        masteredIds: [],
        masteredMistakes: {},
        activePool: [],
        currentRound: 0,
        filterType: "all",
        settings: custom,
        ui: createDefaultUiPreferences(),
      },
      { updateDefaultSettings: true },
    );
    expect(loadDefaultSettings().tts).toEqual(createDefaultSettings().tts);
  });
});

// ---------------------------------------------------------------------------
// createActivePoolItem
// ---------------------------------------------------------------------------

describe("createActivePoolItem", () => {
  it("初始字段符合预期", () => {
    const item = createActivePoolItem("q1");
    expect(item.id).toBe("q1");
    expect(item.consecutiveCorrect).toBe(0);
    expect(item.hasEverMistaken).toBe(false);
    expect(item.hasBeenShown).toBe(false);
    expect(item.lastSelectedRound).toBe(0);
  });

  it("lastSelectedRound 不再与 activePoolSize 联动", () => {
    expect(createActivePoolItem("q1").lastSelectedRound).toBe(0);
  });

  it("lastSelectedRound 以当前轮次为基准", () => {
    expect(createActivePoolItem("q1", 42).lastSelectedRound).toBe(42);
    expect(createActivePoolItem("q1", 3241).lastSelectedRound).toBe(3241);
  });
});

describe("shouldRequeueActivePoolItem", () => {
  it("显式 hasBeenShown=false 时需要回流", () => {
    expect(shouldRequeueActivePoolItem(createActivePoolItem("q1"))).toBe(true);
  });

  it("显式 hasBeenShown=true 时保留", () => {
    expect(
      shouldRequeueActivePoolItem({
        ...createActivePoolItem("q1"),
        hasBeenShown: true,
      }),
    ).toBe(false);
  });

  it("兼容旧状态：没有 hasBeenShown 但已有作答痕迹时保留", () => {
    const item = {
      id: "q1",
      consecutiveCorrect: 1,
      hasEverMistaken: false,
      lastSelectedRound: 3,
    } as ActivePoolItem;

    expect(shouldRequeueActivePoolItem(item)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// loadStoredState
// ---------------------------------------------------------------------------

describe("loadStoredState", () => {
  it("localStorage 为空 → 返回默认状态", () => {
    const state = loadStoredState(HASH);
    expect(state.masteredIds).toEqual([]);
    expect(state.activePool).toEqual([]);
    expect(state.currentRound).toBe(0);
    expect(state.filterType).toBe("all");
    expect(state.settings).toEqual(createDefaultSettings());
    expect(state.ui).toEqual({ progressFocused: false, showPool: false });
  });

  it("无 bank state 的新题库使用 general 配置里的默认模板", () => {
    seedDefaultSettings({
      activePoolSize: 42,
      correctStreakToMaster: 5,
      correctStreakAfterMistake: 8,
      selectionMode: "sequential",
      notifyNewQuestionInPool: true,
    });

    const state = loadStoredState("new_hash");

    expect(state.settings).toEqual({
      activePoolSize: 42,
      correctStreakToMaster: 5,
      correctStreakAfterMistake: 8,
      selectionMode: "sequential",
      notifyNewQuestionInPool: true,
      autoSubmitOnSelection: true,
      autoNextOnCorrect: false,
      retryBlankOnWrong: false,
      tts: createDefaultTtsSettings(),
    });
  });

  it("没有持久化默认模板时，新题库使用代码默认值", () => {
    const state = loadStoredState("fresh_hash");

    expect(state.settings).toEqual(createDefaultSettings());
  });

  it("ui 段缺失字段 → 用默认值补齐", () => {
    const partial = {
      masteredIds: [],
      activePool: [],
      currentRound: 0,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: { progressFocused: true }, // 缺 showPool（模拟老存储）
    };
    localStorage.setItem(STORAGE_PREFIX_STATE + HASH, JSON.stringify(partial));
    const loaded = loadStoredState(HASH);
    expect(loaded.ui.progressFocused).toBe(true);
    expect(loaded.ui.showPool).toBe(false);
  });

  it("bank settings 部分字段缺失时，用持久化默认模板补齐", () => {
    seedDefaultSettings({
      activePoolSize: 33,
      correctStreakToMaster: 4,
      correctStreakAfterMistake: 7,
      selectionMode: "sequential",
      notifyNewQuestionInPool: true,
    });
    const partial = {
      masteredIds: [],
      activePool: [],
      currentRound: 0,
      filterType: "all",
      // 只显式给了 activePoolSize，其余字段应从默认模板继承
      settings: { activePoolSize: 30 },
    };
    localStorage.setItem(STORAGE_PREFIX_STATE + HASH, JSON.stringify(partial));

    const loaded = loadStoredState(HASH);

    expect(loaded.settings.activePoolSize).toBe(30);
    expect(loaded.settings.correctStreakToMaster).toBe(4);
    expect(loaded.settings.correctStreakAfterMistake).toBe(7);
    expect(loaded.settings.selectionMode).toBe("sequential");
    expect(loaded.settings.notifyNewQuestionInPool).toBe(true);
  });

  it("ui 段完整 round-trip", () => {
    const stored: StoredState = {
      masteredIds: [],
      activePool: [],
      currentRound: 0,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: { progressFocused: true, showPool: true },
    };
    localStorage.setItem(STORAGE_PREFIX_STATE + HASH, JSON.stringify(stored));
    const loaded = loadStoredState(HASH);
    expect(loaded.ui).toEqual({ progressFocused: true, showPool: true });
  });

  it("有完整数据 → 解析正确", () => {
    const stored: StoredState = {
      masteredIds: ["a", "b"],
      activePool: [createActivePoolItem("c")],
      currentRound: 7,
      filterType: "single",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
    };
    localStorage.setItem(STORAGE_PREFIX_STATE + HASH, JSON.stringify(stored));
    const loaded = loadStoredState(HASH);
    expect(loaded.masteredIds).toEqual(["a", "b"]);
    expect(loaded.activePool).toHaveLength(1);
    expect(loaded.activePool[0].id).toBe("c");
    expect(loaded.currentRound).toBe(7);
    expect(loaded.filterType).toBe("single");
  });

  it("settings 内容非法 → 钳值 / 回退默认", () => {
    const partial = {
      masteredIds: [],
      activePool: [],
      currentRound: 0,
      filterType: "all",
      settings: { activePoolSize: 1000, selectionMode: "nope" },
    };
    localStorage.setItem(STORAGE_PREFIX_STATE + HASH, JSON.stringify(partial));
    const loaded = loadStoredState(HASH);
    expect(loaded.settings.activePoolSize).toBe(100);
    expect(loaded.settings.selectionMode).toBe("random");
    expect(loaded.settings.correctStreakToMaster).toBe(
      CORRECT_STREAK_TO_MASTER,
    );
    expect(loaded.settings.correctStreakAfterMistake).toBe(
      CORRECT_STREAK_AFTER_MISTAKE,
    );
  });

  it("损坏 JSON → 不抛错，返回默认状态", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    localStorage.setItem(STORAGE_PREFIX_STATE + HASH, "{not valid json");
    const loaded = loadStoredState(HASH);
    expect(loaded).toEqual({
      masteredIds: [],
      masteredMistakes: {},
      activePool: [],
      currentRound: 0,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: { progressFocused: false, showPool: false },
    });
  });

  it("不同 hash 互不影响", () => {
    const a: StoredState = {
      masteredIds: ["a"],
      activePool: [],
      currentRound: 1,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
    };
    localStorage.setItem(STORAGE_PREFIX_STATE + "h1", JSON.stringify(a));
    expect(loadStoredState("h1").masteredIds).toEqual(["a"]);
    expect(loadStoredState("h2").masteredIds).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// saveState / round-trip
// ---------------------------------------------------------------------------

describe("saveState", () => {
  it("saveState → loadStoredState round-trip", () => {
    const runtime: RuntimeState = {
      masteredIds: ["a"],
      masteredMistakes: {},
      activePool: [createActivePoolItem("b")],
      currentRound: 3,
      filterType: "blank",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
      pendingIds: ["c", "d"],
    };
    saveState(HASH, runtime);
    const loaded = loadStoredState(HASH);
    expect(loaded.masteredIds).toEqual(["a"]);
    expect(loaded.activePool).toHaveLength(1);
    expect(loaded.activePool[0].id).toBe("b");
    expect(loaded.currentRound).toBe(3);
    expect(loaded.filterType).toBe("blank");
  });

  it("不持久化 pendingIds", () => {
    const runtime: RuntimeState = {
      masteredIds: [],
      masteredMistakes: {},
      activePool: [],
      currentRound: 0,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
      pendingIds: ["x", "y", "z"],
    };
    saveState(HASH, runtime);
    const raw = localStorage.getItem(STORAGE_PREFIX_STATE + HASH)!;
    const parsed = JSON.parse(raw);
    expect(parsed).not.toHaveProperty("pendingIds");
  });

  it("默认不更新持久化默认设置", () => {
    const runtime: RuntimeState = {
      masteredIds: [],
      masteredMistakes: {},
      activePool: [],
      currentRound: 0,
      filterType: "all",
      settings: { ...createDefaultSettings(), activePoolSize: 33 },
      ui: createDefaultUiPreferences(),
      pendingIds: [],
    };

    saveState(HASH, runtime);

    expect(localStorage.getItem(STORAGE_KEY_GENERAL)).toBeNull();
  });

  it("传入 updateDefaultSettings 时同步写入 general 配置的默认模板", () => {
    const runtime: RuntimeState = {
      masteredIds: [],
      masteredMistakes: {},
      activePool: [],
      currentRound: 0,
      filterType: "all",
      settings: {
        ...createDefaultSettings(),
        activePoolSize: 24,
        selectionMode: "sequential",
        notifyNewQuestionInPool: true,
      },
      ui: createDefaultUiPreferences(),
      pendingIds: [],
    };

    saveState(HASH, runtime, { updateDefaultSettings: true });

    expect(readGeneralDefaultSettings()).toEqual(runtime.settings);
  });

  it("写入配额异常仅 warn 不抛错", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceeded");
      });
    const runtime: RuntimeState = {
      masteredIds: [],
      masteredMistakes: {},
      activePool: [],
      currentRound: 0,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
      pendingIds: [],
    };
    expect(() => saveState(HASH, runtime)).not.toThrow();
    expect(warn).toHaveBeenCalled();
    setItem.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// resetStoredState
// ---------------------------------------------------------------------------

describe("resetStoredState", () => {
  it("移除 localStorage 里的 state key", () => {
    saveState(HASH, {
      masteredIds: ["a"],
      activePool: [],
      currentRound: 5,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
    });
    expect(localStorage.getItem(STORAGE_PREFIX_STATE + HASH)).not.toBeNull();
    resetStoredState(HASH);
    expect(localStorage.getItem(STORAGE_PREFIX_STATE + HASH)).toBeNull();
  });

  it("保留前次的 filterType 和 settings", () => {
    const settings = {
      ...createDefaultSettings(),
      notifyNewQuestionInPool: true,
      activePoolSize: 30,
    };
    saveState(HASH, {
      masteredIds: ["a", "b"],
      activePool: [createActivePoolItem("c")],
      currentRound: 10,
      filterType: "single",
      settings,
      ui: createDefaultUiPreferences(),
    });
    const reset = resetStoredState(HASH);
    expect(reset.filterType).toBe("single");
    expect(reset.settings.notifyNewQuestionInPool).toBe(true);
    expect(reset.settings.activePoolSize).toBe(30);
  });

  it("其他字段重置为默认", () => {
    saveState(HASH, {
      masteredIds: ["a", "b"],
      activePool: [createActivePoolItem("c")],
      currentRound: 10,
      filterType: "single",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
    });
    const reset = resetStoredState(HASH);
    expect(reset.masteredIds).toEqual([]);
    expect(reset.activePool).toEqual([]);
    expect(reset.currentRound).toBe(0);
  });

  it("无前次数据时也能调用 → 返回纯默认状态", () => {
    const reset = resetStoredState(HASH);
    expect(reset.masteredIds).toEqual([]);
    expect(reset.activePool).toEqual([]);
    expect(reset.currentRound).toBe(0);
    expect(reset.filterType).toBe("all");
    expect(reset.settings).toEqual(createDefaultSettings());
  });
});

// ---------------------------------------------------------------------------
// filterQuestions
// ---------------------------------------------------------------------------

describe("filterQuestions", () => {
  const questions: Question[] = [
    makeQuestion("a", "judgment"),
    makeQuestion("b", "single"),
    makeQuestion("c", "multiple"),
    makeQuestion("d", "blank"),
    makeQuestion("e", "single"),
  ];

  it('"all" → 全部', () => {
    expect(filterQuestions(questions, "all")).toEqual(questions);
  });

  it("具体类型 → 仅该类型", () => {
    expect(filterQuestions(questions, "single").map((q) => q.id)).toEqual([
      "b",
      "e",
    ]);
    expect(filterQuestions(questions, "judgment").map((q) => q.id)).toEqual([
      "a",
    ]);
    expect(filterQuestions(questions, "multiple").map((q) => q.id)).toEqual([
      "c",
    ]);
    expect(filterQuestions(questions, "blank").map((q) => q.id)).toEqual(["d"]);
  });

  it("无匹配 → 空数组", () => {
    const onlyJudgment = [makeQuestion("a", "judgment")];
    expect(filterQuestions(onlyJudgment, "single")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// computePendingIds
// ---------------------------------------------------------------------------

describe("computePendingIds", () => {
  it("减去 masteredIds 和 activePool 中的 id", () => {
    const questions = [
      makeQuestion("a"),
      makeQuestion("b"),
      makeQuestion("c"),
      makeQuestion("d"),
    ];
    const state: StoredState = {
      masteredIds: ["a"],
      activePool: [createActivePoolItem("b")],
      currentRound: 0,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
    };
    expect(computePendingIds(questions, state)).toEqual(["c", "d"]);
  });

  it("按 filterType 过滤", () => {
    const questions = [
      makeQuestion("a", "judgment"),
      makeQuestion("b", "single"),
      makeQuestion("c", "single"),
      makeQuestion("d", "blank"),
    ];
    const state: StoredState = {
      masteredIds: [],
      activePool: [],
      currentRound: 0,
      filterType: "single",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
    };
    expect(computePendingIds(questions, state)).toEqual(["b", "c"]);
  });

  it("空题库 → 空 pendingIds", () => {
    const state: StoredState = {
      masteredIds: [],
      activePool: [],
      currentRound: 0,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
    };
    expect(computePendingIds([], state)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// buildRuntimeState
// ---------------------------------------------------------------------------

describe("buildRuntimeState", () => {
  it("activePool 保留当前 filter 外的 carry-over 题", () => {
    const questions = [
      makeQuestion("a", "judgment"),
      makeQuestion("b", "single"),
      makeQuestion("c", "single"),
    ];
    const state: StoredState = {
      masteredIds: [],
      activePool: [createActivePoolItem("a"), createActivePoolItem("b")],
      currentRound: 0,
      filterType: "single",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
    };
    const runtime = buildRuntimeState(questions, state);
    expect(runtime.activePool.map((i) => i.id)).toEqual(["a", "b"]);
  });

  it("activePool 剔除题库里不存在的题", () => {
    const questions = [
      makeQuestion("a", "judgment"),
      makeQuestion("b", "single"),
    ];
    const state: StoredState = {
      masteredIds: [],
      activePool: [createActivePoolItem("a"), createActivePoolItem("deleted")],
      currentRound: 0,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
    };
    const runtime = buildRuntimeState(questions, state);
    expect(runtime.activePool.map((i) => i.id)).toEqual(["a"]);
  });

  it("pendingIds 反映 filter 范围、排除 mastered/active", () => {
    const questions = [
      makeQuestion("a", "single"),
      makeQuestion("b", "single"),
      makeQuestion("c", "single"),
      makeQuestion("d", "judgment"),
    ];
    const state: StoredState = {
      masteredIds: ["a"],
      activePool: [createActivePoolItem("b")],
      currentRound: 0,
      filterType: "single",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
    };
    const runtime = buildRuntimeState(questions, state);
    expect(runtime.pendingIds).toEqual(["c"]);
  });

  it("filterType=all 时 pendingIds 包含全部非 mastered 非 active 的题", () => {
    const questions = [makeQuestion("a"), makeQuestion("b"), makeQuestion("c")];
    const state: StoredState = {
      masteredIds: [],
      activePool: [],
      currentRound: 0,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
    };
    const runtime = buildRuntimeState(questions, state);
    expect(runtime.pendingIds).toEqual(["a", "b", "c"]);
  });

  it("保留原 StoredState 的其它字段，并剔除题库中已不存在的 masteredIds", () => {
    const questions = [makeQuestion("a")];
    const state: StoredState = {
      masteredIds: ["a", "deleted-id"],
      activePool: [],
      currentRound: 42,
      filterType: "all",
      settings: { ...createDefaultSettings(), notifyNewQuestionInPool: true },
      ui: createDefaultUiPreferences(),
    };
    const runtime = buildRuntimeState(questions, state);
    expect(runtime.currentRound).toBe(42);
    expect(runtime.masteredIds).toEqual(["a"]);
    expect(runtime.settings.notifyNewQuestionInPool).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// getActivePoolItem
// ---------------------------------------------------------------------------

describe("getActivePoolItem", () => {
  function makeRuntime(pool: ActivePoolItem[]): RuntimeState {
    return {
      masteredIds: [],
      masteredMistakes: {},
      activePool: pool,
      currentRound: 0,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
      pendingIds: [],
    };
  }

  it("命中 → 返回该项", () => {
    const item = createActivePoolItem("a");
    const state = makeRuntime([item, createActivePoolItem("b")]);
    expect(getActivePoolItem(state, "a")).toBe(item);
  });

  it("未命中 → undefined", () => {
    const state = makeRuntime([createActivePoolItem("a")]);
    expect(getActivePoolItem(state, "z")).toBeUndefined();
  });

  it("空池 → undefined", () => {
    const state = makeRuntime([]);
    expect(getActivePoolItem(state, "a")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 记忆进度：题库里已不存在的题目要被丢掉
// ---------------------------------------------------------------------------

describe("buildRuntimeState 对记忆进度的清理", () => {
  const memoryQuestions: MemoryQuestion[] = [
    { id: "m1", type: "memory", question: "q1", answer: "a1" },
    { id: "m2", type: "memory", question: "q2", answer: "a2" },
  ];

  function stateWithStaleProgress(): StoredState {
    return {
      masteredIds: [],
      masteredMistakes: {},
      activePool: [],
      currentRound: 0,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: { progressFocused: false, showPool: false },
      memory: {
        progress: {
          m1: {
            state: "reviewing",
            level: 3,
            streak: 0,
            nextDue: 1789315200000,
            lapses: 0,
          },
          // 题库里已经没有这道卡了（改过题库 / 手改过进度）
          gone: {
            state: "mastered",
            level: 0,
            streak: 0,
            nextDue: 0,
            lapses: 1,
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
            day: 20250101,
            queue: ["m1", "gone"],
            currentId: "m1",
            answered: false,
            doneIds: [],
            touchedIds: ["m1", "gone"],
            targets: { m1: 2, gone: 2 },
            failed: ["m1", "gone"],
            streaks: {},
            rev: 1,
          },
        },
      },
    };
  }

  it("丢掉题库里不存在的进度条目与对应的待办", () => {
    const runtime = buildRuntimeState(
      memoryQuestions,
      stateWithStaleProgress(),
    );

    expect(Object.keys(runtime.memory!.progress)).toEqual(["m1"]);
    expect(runtime.memory!.sessions?.review?.targets).toEqual({ m1: 2 });
    expect(runtime.memory!.sessions?.review?.queue).toEqual(["m1"]);
    expect(runtime.memory!.settings).toEqual({
      graduateReviews: 4,
      targetRetention: 0.9,
      roundTarget: 5,
      lockRoundPool: false,
    });
  });

  it("刷题模式题库（没有 memory 段）不受影响", () => {
    const runtime = buildRuntimeState(memoryQuestions, {
      ...stateWithStaleProgress(),
      memory: undefined,
    });
    expect(runtime.memory).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// stageOf：题目阶段的唯一判据
// ---------------------------------------------------------------------------

describe("stageOf", () => {
  const questions = [makeQuestion("a"), makeQuestion("b"), makeQuestion("c")];

  function state(masteredIds: string[], pooledIds: string[]): RuntimeState {
    return buildRuntimeState(questions, {
      masteredIds,
      masteredMistakes: {},
      activePool: pooledIds.map((id) => createActivePoolItem(id, 1)),
      currentRound: 1,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: { progressFocused: false, showPool: false },
    });
  }

  it("四种阶段各归各位", () => {
    const runtime = state(["a"], ["b"]);
    expect(stageOf(runtime, "a")).toBe("mastered");
    expect(stageOf(runtime, "b")).toBe("active");
    expect(stageOf(runtime, "c")).toBe("pending");
    expect(stageOf(runtime, "nope")).toBe("absent");
  });

  it("已掌握优先于池子：同一条 id 同时出现在两处时不会被当成「学习中」", () => {
    // 脏数据才会这样，但判据必须是确定的（以前三处各写一遍时，
    // 不同调用点会给出不同答案）
    const runtime = state(["a"], ["a"]);
    expect(stageOf(runtime, "a")).toBe("mastered");
  });

  it("被当前筛选排除的题是 absent，不是 pending", () => {
    const mixed = [
      makeQuestion("single", "single"),
      makeQuestion("judge", "judgment"),
    ];
    const runtime = buildRuntimeState(mixed, {
      masteredIds: [],
      masteredMistakes: {},
      activePool: [],
      currentRound: 0,
      filterType: "single",
      settings: createDefaultSettings(),
      ui: { progressFocused: false, showPool: false },
    });
    expect(stageOf(runtime, "single")).toBe("pending");
    expect(stageOf(runtime, "judge")).toBe("absent");
  });
});

// ---------------------------------------------------------------------------
// 「这份存档有没有被用户动过」
// ---------------------------------------------------------------------------

describe("isUntouchedStoredState / removeStoredState", () => {
  it("刚建出来的那份就是「没动过」", () => {
    expect(isUntouchedStoredState(createEmptyStoredState())).toBe(true);
  });

  it("进度 / 设置 / 墓碑戳 / 会话 / 今天学过，任何一项都算动过", () => {
    const base = createEmptyStoredState();

    expect(
      isUntouchedStoredState({ ...base, masteredIds: ["a"] }),
      "学会了卡",
    ).toBe(false);
    expect(
      isUntouchedStoredState({
        ...base,
        settings: { ...base.settings, correctStreakToMaster: 2 },
      }),
      "调过按库设置",
    ).toBe(false);
    expect(
      isUntouchedStoredState({
        ...base,
        ui: { progressFocused: true, showPool: false },
      }),
      "动过界面偏好",
    ).toBe(false);
    expect(
      isUntouchedStoredState({ ...base, resetRev: 1 }),
      "重置过（墓碑戳不能丢）",
    ).toBe(false);
    expect(
      isUntouchedStoredState({ ...base, currentRound: 3 }),
      "只剩答题计数：记忆模式不读它，不算内容",
    ).toBe(true);
    expect(
      isUntouchedStoredState({
        ...base,
        memory: { progress: {}, settings: createDefaultMemorySettings() },
      }),
      "只有设置段的空壳仍然算没动过",
    ).toBe(true);
    expect(
      isUntouchedStoredState({
        ...base,
        memory: {
          progress: {},
          settings: { ...createDefaultMemorySettings(), roundTarget: 8 },
        },
      }),
      "调过记忆模式设置",
    ).toBe(false);
    expect(
      isUntouchedStoredState({
        ...base,
        memory: {
          progress: {},
          settings: createDefaultMemorySettings(),
          learnedDay: 20250101,
        },
      }),
      "今天学完过一轮",
    ).toBe(false);
    expect(
      isUntouchedStoredState({
        ...base,
        memory: {
          progress: {},
          settings: createDefaultMemorySettings(),
          sessions: {
            review: {
              day: 20250101,
              queue: ["a"],
              currentId: null,
              answered: false,
              doneIds: [],
              touchedIds: [],
              targets: {},
              failed: [],
              streaks: {},
              rev: 1,
            },
          },
        },
      }),
      "还有一份会话",
    ).toBe(false);
  });

  it("removeStoredState 只删这一份，别的不动", () => {
    saveState(HASH, createEmptyStoredState());
    saveState("other", createEmptyStoredState());

    removeStoredState(HASH);

    expect(localStorage.getItem(STORAGE_PREFIX_STATE + HASH)).toBeNull();
    expect(localStorage.getItem(STORAGE_PREFIX_STATE + "other")).not.toBeNull();
  });
});
