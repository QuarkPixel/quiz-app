import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { tick } from "svelte";
import {
  QuizSession,
  SUBMIT_COOLDOWN_MS,
} from "@/quiz/session/QuizSession.svelte";
import type { QuizBank } from "@/source/types";
import type { Question, QuestionType, StoredState } from "@/types";
import {
  saveState,
  loadStoredState,
  createActivePoolItem,
  createDefaultSettings,
} from "@/store";
import { STORAGE_KEY_GENERAL } from "@/config";
import { QuestionCopyPattern } from "@/quiz/types/types";
import { globalSettingsStore } from "@/features/globalSettings.svelte";

const { writeTextMock, readTextMock } = vi.hoisted(() => ({
  writeTextMock: vi.fn(),
  readTextMock: vi.fn(),
}));

vi.mock("clipboard-polyfill", () => ({
  writeText: writeTextMock,
  readText: readTextMock,
}));

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const HASH = "test_session_hash";

function q(
  id: string,
  type: QuestionType,
  answer: Question["answer"],
  options?: { text: string }[],
): Question {
  return { id, type, question: `q-${id}`, answer, options };
}

function makeBank(questions?: Question[]): QuizBank {
  return {
    id: HASH,
    name: "test bank",
    mode: "quiz",
    questions: questions ?? [
      q("judgment_1", "judgment", true),
      q("judgment_2", "judgment", false),
      q("single_1", "single", [0], [{ text: "A" }, { text: "B" }]),
      q("blank_1", "blank", "hello"),
    ],
  };
}

function makeDeps() {
  const flash = vi.fn();
  const toast = vi.fn();
  return {
    deps: { flash, toast },
    flash,
    toast,
  };
}

beforeEach(() => {
  localStorage.clear();
  // 全局设置是应用级单例，清空 localStorage 后需要同步重置内存值。
  globalSettingsStore.reload();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// 构造 & initialize
// ---------------------------------------------------------------------------

describe("QuizSession 构造", () => {
  it("constructor 从 localStorage 加载默认 state", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    expect(session.appState.masteredIds).toEqual([]);
    expect(session.appState.activePool).toEqual([]);
    expect(session.appState.ui.progressFocused).toBe(false);
    expect(session.appState.ui.showPool).toBe(false);
    expect(session.currentQuestion).toBeNull();
  });

  it("constructor 从 localStorage 加载已有 state", () => {
    saveState(HASH, {
      masteredIds: ["judgment_1"],
      masteredMistakes: {},
      activePool: [],
      currentRound: 7,
      filterType: "single",
      settings: createDefaultSettings(),
      ui: { progressFocused: true, showPool: true },
    });
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    expect(session.appState.masteredIds).toEqual(["judgment_1"]);
    expect(session.appState.currentRound).toBe(7);
    expect(session.appState.filterType).toBe("single");
    expect(session.appState.ui.progressFocused).toBe(true);
    expect(session.appState.ui.showPool).toBe(true);
  });

  it("filterOptions 在构造时计算一次", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    expect(session.filterOptions.length).toBeGreaterThan(0);
  });

  it("initialize() 后 activePool 被填充、currentQuestion 非空", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    session.initialize();
    expect(session.appState.activePool.length).toBeGreaterThan(0);
    expect(session.currentQuestion).not.toBeNull();
    const currentItem = session.appState.activePool.find(
      (item) => item.id === session.currentQuestion?.id,
    );
    expect(currentItem?.hasBeenShown).toBe(true);
    expect(
      session.appState.activePool.some(
        (item) => item.id !== session.currentQuestion?.id && !item.hasBeenShown,
      ),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// submit
// ---------------------------------------------------------------------------

describe("submit", () => {
  function bootstrap(
    answer: Question["answer"],
    type: QuestionType = "judgment",
  ) {
    const { deps, flash, toast } = makeDeps();
    const questions = [q("only_q", type, answer)];
    const session = new QuizSession(makeBank(questions), deps);
    session.initialize();
    return { session, flash, toast };
  }

  it('答对：showResult/isCorrect=true, flash("correct")', () => {
    const { session, flash } = bootstrap(true);
    // judgment 题：button 0 = "正确"，button 1 = "错误"
    // answer=true → 正确按钮 (selectedAnswers=[0])
    session.selectedAnswers = [0];
    session.submit();
    expect(session.showResult).toBe(true);
    expect(session.isCorrect).toBe(true);
    expect(flash).toHaveBeenCalledWith("correct");
  });

  it('答错：isCorrect=false, flash("wrong"), hasEverMistaken 被打上', () => {
    const { session, flash } = bootstrap(true);
    session.selectedAnswers = [1]; // 选 "错误"
    session.submit();
    expect(session.isCorrect).toBe(false);
    expect(flash).toHaveBeenCalledWith("wrong");
    const item = session.appState.activePool.find((i) => i.id === "only_q");
    expect(item?.hasEverMistaken).toBe(true);
  });

  it("currentQuestion 为 null 时 submit 不生效", () => {
    const { deps, flash } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    // 未 initialize → currentQuestion=null
    session.submit();
    expect(session.showResult).toBe(false);
    expect(flash).not.toHaveBeenCalled();
  });

  it("autoNextOnCorrect=true 且答对 → 自动 selectNext", () => {
    const { deps } = makeDeps();
    const questions = [q("a", "judgment", true), q("b", "judgment", true)];
    const session = new QuizSession(makeBank(questions), deps);
    session.appState.settings.autoNextOnCorrect = true;
    session.initialize();
    const firstId = session.currentQuestion!.id;
    session.selectedAnswers = [0]; // judgment answer=true 的正确按钮
    session.submit();
    // 自动跳过后，新一题不再是上一题
    expect(session.showResult).toBe(false);
    expect(session.currentQuestion?.id).not.toBe(firstId);
  });
});

// ---------------------------------------------------------------------------
// treatLastAnswerAsCorrect
// ---------------------------------------------------------------------------

describe("treatLastAnswerAsCorrect", () => {
  it("rewind 到 submit 前状态再以 correct=true 重跑", () => {
    const { deps, flash } = makeDeps();
    const questions = [q("only_q", "judgment", true)];
    const session = new QuizSession(makeBank(questions), deps);
    session.initialize();
    session.selectedAnswers = [1]; // 答错（选 "错误"）
    session.submit();

    expect(session.isCorrect).toBe(false);
    const itemAfterWrong = session.appState.activePool.find(
      (i) => i.id === "only_q",
    );
    expect(itemAfterWrong?.hasEverMistaken).toBe(true);

    // 当作正确
    session.treatLastAnswerAsCorrect();
    expect(session.isCorrect).toBe(true);
    // rewind 后再走一次 correct=true，hasEverMistaken 不应该被这次 typo 打上
    const itemAfterRewind = session.appState.activePool.find(
      (i) => i.id === "only_q",
    );
    expect(itemAfterRewind?.hasEverMistaken).toBe(false);
    expect(itemAfterRewind?.consecutiveCorrect).toBe(1);
    expect(flash).toHaveBeenLastCalledWith("correct");
  });

  it("没有 preSubmitState 时 no-op", () => {
    const { deps, flash } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    session.initialize();
    session.treatLastAnswerAsCorrect();
    // flash 不应该被调用
    expect(flash).not.toHaveBeenCalled();
  });

  it("rewind 仅回滚当前题结果，不覆盖判分后对 ui.showPool 和其他题目掌握态的修改", () => {
    const { deps } = makeDeps();
    const questions = [
      q("q1", "judgment", true),
      q("q2", "judgment", false),
      q("q3", "judgment", true),
    ];
    const session = new QuizSession(makeBank(questions), deps);
    session.appState.settings.selectionMode = "sequential";
    session.appState.settings.correctStreakToMaster = 2;
    session.initialize();

    const currentId = session.currentQuestion!.id;
    const otherId = questions.find((item) => item.id !== currentId)!.id;

    // 判错进入 judged 屏
    session.selectedAnswers = [currentId === "q2" ? 0 : 1];
    session.submit();
    expect(session.isCorrect).toBe(false);

    // 判分页停留期间修改 ui.showPool 并掌握另一道题
    session.togglePool();
    session.markAsMastered(otherId);
    expect(session.appState.ui.showPool).toBe(true);
    expect(session.appState.masteredIds).toContain(otherId);

    // 「视作正确」只回滚当前题，保留上面的所有变更
    session.treatLastAnswerAsCorrect();
    expect(session.isCorrect).toBe(true);
    expect(session.appState.ui.showPool).toBe(true);
    expect(session.appState.masteredIds).toContain(otherId);
    expect(
      session.appState.activePool.find((item) => item.id === otherId),
    ).toBeUndefined();
    const currentItem = session.appState.activePool.find(
      (item) => item.id === currentId,
    );
    expect(currentItem?.hasEverMistaken).toBe(false);
    expect(currentItem?.consecutiveCorrect).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// markCurrentAsMastered
// ---------------------------------------------------------------------------

describe("markCurrentAsMastered", () => {
  it("当前题进 masteredIds、出 activePool，切下一题", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    session.initialize();
    const targetId = session.currentQuestion!.id;
    session.markCurrentAsMastered();
    expect(session.appState.masteredIds).toContain(targetId);
    expect(
      session.appState.activePool.find((i) => i.id === targetId),
    ).toBeUndefined();
  });

  it("当前题标记已掌握后若有新题入池，会先进入预览", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    session.initialize();
    session.appState.settings.notifyNewQuestionInPool = true;
    session.queueNewQuestions([
      session.questions.find((q) => q.id !== session.currentQuestion!.id)!,
    ]);

    session.markCurrentAsMastered();

    expect(session.isPreviewingNewQuestion).toBe(true);
    expect(session.currentNewQuestion).not.toBeNull();
  });
});

describe("markAsMastered（任一池项）", () => {
  it("掌握非当前题：进 masteredIds、出 activePool，不切下一题", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    session.initialize();
    const currentId = session.currentQuestion!.id;
    // 找一道池内非当前的题
    const other = session.appState.activePool.find((i) => i.id !== currentId);
    if (!other) throw new Error("fixture 池中应有非当前题");

    session.markAsMastered(other.id);
    expect(session.appState.masteredIds).toContain(other.id);
    expect(
      session.appState.activePool.find((i) => i.id === other.id),
    ).toBeUndefined();
    // currentQuestion 不变（不掌握当前题就不切下一题）
    expect(session.currentQuestion?.id).toBe(currentId);
  });

  it("掌握当前题：会自动切下一题", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    session.initialize();
    const before = session.currentQuestion!.id;
    session.markAsMastered(before);
    expect(session.appState.masteredIds).toContain(before);
    // 题库总共 4 道，掌握 1 道还有 3 道可选
    expect(session.currentQuestion?.id).not.toBe(before);
  });
});

// ---------------------------------------------------------------------------
// setFilter
// ---------------------------------------------------------------------------

describe("setFilter", () => {
  it("filterType 切换后 appState.filterType 更新且 selectNext", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    session.appState.settings.selectionMode = "sequential";

    const accepted = session.setFilter("single");

    expect(accepted).toBe(true);
    expect(session.appState.filterType).toBe("single");
    expect(session.currentQuestion?.type).toBe("single");
  });

  it("filterType 相同时 no-op", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    session.initialize();
    const before = session.currentQuestion;
    session.setFilter("all");
    expect(session.currentQuestion).toBe(before); // 不变
  });

  it("切换会排除已展示活动题时，进入待确认且不改 filterType", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    session.appState = {
      ...session.appState,
      filterType: "all",
      activePool: [{ ...createActivePoolItem("single_1"), hasBeenShown: true }],
      pendingIds: [],
    };

    const accepted = session.setFilter("blank");

    expect(accepted).toBe(false);
    expect(session.pendingFilterType).toBe("blank");
    expect(session.appState.filterType).toBe("all");
  });

  it("取消待确认筛选切换时不改变状态", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    session.appState = {
      ...session.appState,
      filterType: "all",
      activePool: [{ ...createActivePoolItem("single_1"), hasBeenShown: true }],
      pendingIds: [],
    };

    session.setFilter("blank");
    session.cancelPendingFilterChange();

    expect(session.pendingFilterType).toBeNull();
    expect(session.appState.filterType).toBe("all");
    expect(session.appState.activePool.map((item) => item.id)).toEqual([
      "single_1",
    ]);
  });

  it("确认保留当前题目：保留已展示题，未展示题按新 filter 重新入池", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(
      makeBank([
        q("single_1", "single", [0], [{ text: "A" }]),
        q("blank_1", "blank", "x"),
        q("blank_2", "blank", "y"),
        q("judgment_1", "judgment", true),
      ]),
      deps,
    );
    session.appState = {
      ...session.appState,
      filterType: "all",
      settings: {
        ...session.appState.settings,
        activePoolSize: 5,
        selectionMode: "sequential",
      },
      activePool: [
        { ...createActivePoolItem("single_1"), hasBeenShown: true },
        createActivePoolItem("judgment_1"),
      ],
      pendingIds: [],
    };

    session.setFilter("blank");
    session.confirmPendingFilterChange("keep-shown");

    expect(session.pendingFilterType).toBeNull();
    expect(session.appState.filterType).toBe("blank");
    expect(session.appState.activePool.map((item) => item.id)).toEqual([
      "single_1",
      "blank_1",
      "blank_2",
    ]);
    expect(
      session.appState.activePool.some((item) => item.id === "judgment_1"),
    ).toBe(false);
  });

  it("确认清空活动题池：只按新 filter 重新补池", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    session.appState = {
      ...session.appState,
      filterType: "all",
      settings: {
        ...session.appState.settings,
        activePoolSize: 5,
        selectionMode: "sequential",
      },
      activePool: [
        { ...createActivePoolItem("single_1"), hasBeenShown: true },
        { ...createActivePoolItem("judgment_1"), hasBeenShown: true },
      ],
      pendingIds: [],
    };

    session.setFilter("blank");
    session.confirmPendingFilterChange("clear-active-pool");

    expect(session.pendingFilterType).toBeNull();
    expect(session.appState.filterType).toBe("blank");
    expect(session.appState.activePool.map((item) => item.id)).toEqual([
      "blank_1",
    ]);
    expect(session.currentQuestion?.type).toBe("blank");
  });
});

// ---------------------------------------------------------------------------
// reset
// ---------------------------------------------------------------------------

describe("reset", () => {
  it("masteredIds / activePool 清空，filterType + settings 保留", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    session.initialize();
    session.markCurrentAsMastered();
    expect(session.appState.masteredIds.length).toBeGreaterThan(0);
    if (!session.setFilter("single")) {
      session.confirmPendingFilterChange("clear-active-pool");
    }
    session.appState.settings.notifyNewQuestionInPool = true;
    session.handlePreferenceChange(); // 把按库设置持久化

    session.reset();
    expect(session.appState.masteredIds).toEqual([]);
    expect(session.appState.filterType).toBe("single"); // 保留
    expect(session.appState.settings.notifyNewQuestionInPool).toBe(true); // 保留
  });

  it("reset() 会将递增后的 resetRev 与保留的 settings / filterType / ui 落盘", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    session.initialize();
    session.togglePool();
    if (!session.setFilter("single")) {
      session.confirmPendingFilterChange("clear-active-pool");
    }
    session.appState.settings.notifyNewQuestionInPool = true;
    session.handlePreferenceChange();
    const prevResetRev = loadStoredState(HASH).resetRev ?? 0;

    session.reset();

    const persisted = loadStoredState(HASH);
    expect(persisted.resetRev).toBeGreaterThan(prevResetRev);
    expect(persisted.masteredIds).toEqual([]);
    expect(persisted.filterType).toBe("single");
    expect(persisted.settings.notifyNewQuestionInPool).toBe(true);
    expect(persisted.ui.showPool).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// togglePool / toggleProgressFocus
// ---------------------------------------------------------------------------

describe("UI 偏好 toggle", () => {
  it("togglePool 翻转 ui.showPool 并持久化", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    expect(session.appState.ui.showPool).toBe(false);
    session.togglePool();
    expect(session.appState.ui.showPool).toBe(true);
    // 验证持久化
    expect(loadStoredState(HASH).ui.showPool).toBe(true);
  });

  it("toggleProgressFocus 仅在 stats.learning > 0 时生效", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    // 未 initialize，activePool 为空 → stats.learning === 0
    session.toggleProgressFocus();
    expect(session.appState.ui.progressFocused).toBe(false);
    // initialize 后 activePool 有题
    session.initialize();
    session.toggleProgressFocus();
    expect(session.appState.ui.progressFocused).toBe(true);
  });

  it("全局设置变更写入 general 配置", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);

    session.setSoundEnabled(true);

    const general = JSON.parse(
      localStorage.getItem(STORAGE_KEY_GENERAL) ?? "{}",
    );
    expect(general.globalSettings.soundEnabled).toBe(true);
  });

  it("按库设置变更会同步写入 general 默认模板", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);

    session.appState.settings.activePoolSize = 30;
    session.handleAlgorithmChange();

    const general = JSON.parse(
      localStorage.getItem(STORAGE_KEY_GENERAL) ?? "{}",
    );
    expect(general.defaultSettings.activePoolSize).toBe(30);
  });

  it("新题库会继承 general 配置里的默认模板", () => {
    localStorage.setItem(
      STORAGE_KEY_GENERAL,
      JSON.stringify({
        defaultSettings: {
          ...createDefaultSettings(),
          activePoolSize: 30,
        },
      }),
    );
    const { deps } = makeDeps();

    const session = new QuizSession(makeBank(), deps);

    expect(session.appState.settings.activePoolSize).toBe(30);
  });
});

// ---------------------------------------------------------------------------
// 复制当前题目
// ---------------------------------------------------------------------------

describe("复制当前题目", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    writeTextMock.mockResolvedValue(undefined);
  });

  it("copyCurrentQuestion 写入当前题目文本", async () => {
    const { deps } = makeDeps();

    const session = new QuizSession(
      makeBank([q("only_q", "judgment", true)]),
      deps,
    );
    session.initialize();
    expect(session.copyQuestionStatus).toBe("idle");
    const result = await session.copyCurrentQuestion();

    expect(result).toBe("copied");
    expect(session.copyQuestionStatus).toBe("copied");
    expect(writeTextMock).toHaveBeenCalledWith("判断题：\nq-only_q");
  });

  it("copyCurrentQuestion 支持显式 pattern", async () => {
    const { deps } = makeDeps();

    const session = new QuizSession(
      makeBank([q("only_q", "judgment", true)]),
      deps,
    );
    session.initialize();
    const result = await session.copyCurrentQuestion(
      {},
      QuestionCopyPattern.QuestionWithAnswer,
    );

    expect(result).toBe("copied");
    expect(writeTextMock).toHaveBeenCalledWith(
      "判断题：\nq-only_q\n\n答案：正确",
    );
  });

  it("copyCurrentQuestion 快捷键触发时用 toast 反馈", async () => {
    const { deps, toast } = makeDeps();

    const session = new QuizSession(
      makeBank([q("only_q", "judgment", true)]),
      deps,
    );
    session.initialize();
    const result = await session.copyCurrentQuestion({ announce: true });

    expect(result).toBe("copied");
    expect(session.copyQuestionStatus).toBe("copied");
    expect(toast).toHaveBeenCalledWith(
      "题目已复制到剪贴板",
      expect.any(String),
      "success",
    );
  });

  it("copyCurrentQuestion 无当前题时不写剪贴板", async () => {
    const { deps } = makeDeps();

    const session = new QuizSession(makeBank(), deps);
    const result = await session.copyCurrentQuestion();

    expect(result).toBe("unavailable");
    expect(session.copyQuestionStatus).toBe("idle");
    expect(writeTextMock).not.toHaveBeenCalled();
  });

  it("copyCurrentQuestion 失败时更新复制状态", async () => {
    const { deps } = makeDeps();
    writeTextMock.mockRejectedValue(new Error("denied"));

    const session = new QuizSession(
      makeBank([q("only_q", "judgment", true)]),
      deps,
    );
    session.initialize();
    const result = await session.copyCurrentQuestion();

    expect(result).toBe("error");
    expect(session.copyQuestionStatus).toBe("error");
  });

  it("copyQuestion 默认复制题干和答案", async () => {
    const { deps } = makeDeps();

    const session = new QuizSession(
      makeBank([q("only_q", "judgment", true)]),
      deps,
    );
    const result = await session.copyQuestion(session.questions[0]);

    expect(result).toBe("copied");
    expect(writeTextMock).toHaveBeenCalledWith(
      "判断题：\nq-only_q\n\n答案：正确",
    );
  });
});

describe("新题预览流程", () => {
  it("advanceQuestionFlow 会先展示预览，再继续真正下一题", () => {
    const { deps } = makeDeps();
    const questions = [
      q("current", "judgment", true),
      q("preview", "judgment", false),
      q("next", "judgment", true),
    ];
    const session = new QuizSession(makeBank(questions), deps);
    session.appState.settings.selectionMode = "sequential";
    session.initialize();
    // 答题流的一条正式转移：有新题入池，排进「待提示」队列
    session.queueNewQuestions([questions[1]]);

    session.advanceQuestionFlow();

    expect(session.isPreviewingNewQuestion).toBe(true);
    expect(session.currentNewQuestion?.id).toBe("preview");
    // 预告态屏上就是那道新题（`currentQuestion` 跟着它走）
    expect(session.currentQuestion?.id).toBe("preview");
    expect(session.showResult).toBe(true);

    session.advanceQuestionFlow();

    expect(session.isPreviewingNewQuestion).toBe(false);
    expect(session.currentNewQuestion).toBeNull();
    expect(session.showResult).toBe(false);
    expect(session.currentQuestion?.id).not.toBe("current");
  });

  it("markPreviewQuestionAsMastered 会掌握当前预览题并继续流程", () => {
    const { deps } = makeDeps();
    const questions = [
      q("current", "judgment", true),
      q("preview", "judgment", false),
      q("next", "judgment", true),
    ];
    const session = new QuizSession(makeBank(questions), deps);
    session.appState.settings.selectionMode = "sequential";
    session.initialize();
    session.queueNewQuestions([questions[1]]);
    session.advanceQuestionFlow();

    session.markPreviewQuestionAsMastered();

    expect(session.appState.masteredIds).toContain("preview");
    expect(session.currentNewQuestion).toBeNull();
    expect(session.isPreviewingNewQuestion).toBe(false);
    expect(session.currentQuestion?.id).not.toBe("current");
  });
});

// ---------------------------------------------------------------------------
// 导入导出
// ---------------------------------------------------------------------------

describe("导出 / 导入", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    writeTextMock.mockResolvedValue(undefined);
    readTextMock.mockResolvedValue("");
  });

  it("exportProgress 成功后 exportStatus → copied，toast 调用", async () => {
    const { deps, toast } = makeDeps();

    const session = new QuizSession(makeBank(), deps);
    await session.exportProgress();
    expect(session.exportStatus).toBe("copied");
    expect(writeTextMock).toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(
      "进度已复制到剪贴板",
      expect.any(String),
      "success",
    );
  });

  it("exportProgress 失败 → exportStatus error，toast 报错", async () => {
    const { deps, toast } = makeDeps();
    writeTextMock.mockRejectedValue(new Error("denied"));

    const session = new QuizSession(makeBank(), deps);
    await session.exportProgress();
    expect(session.exportStatus).toBe("error");
    expect(toast).toHaveBeenCalledWith(
      "导出失败",
      expect.any(String),
      "destructive",
    );
  });

  it("startImport 失败 → toast 报错，importConfirmText 不变", async () => {
    const { deps, toast } = makeDeps();
    readTextMock.mockRejectedValue(new Error("denied"));

    const session = new QuizSession(makeBank(), deps);
    await session.startImport();
    expect(toast).toHaveBeenCalledWith(
      "无法导入",
      expect.any(String),
      "destructive",
    );
    expect(session.importConfirmText).toBeNull();
  });

  it("cancelImport 清空 importConfirmText", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    session.importConfirmText = "blah";
    session.cancelImport();
    expect(session.importConfirmText).toBeNull();
  });

  it("applyImportedState 会 sanitize 导入设置后再重建运行态", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    const imported: StoredState = {
      masteredIds: [],
      masteredMistakes: {},
      activePool: [],
      currentRound: 0,
      filterType: "all",
      settings: {
        ...createDefaultSettings(),
        activePoolSize: 9999,
        correctStreakToMaster: 0,
        correctStreakAfterMistake: 999,
        selectionMode: "invalid" as StoredState["settings"]["selectionMode"],
      },
      ui: { progressFocused: false, showPool: false },
    };

    session.applyImportedState(imported);

    expect(session.appState.settings.activePoolSize).toBe(100);
    expect(session.appState.settings.correctStreakToMaster).toBe(1);
    expect(session.appState.settings.correctStreakAfterMistake).toBe(20);
    expect(session.appState.settings.selectionMode).toBe("random");
  });
});

// ---------------------------------------------------------------------------
// derived 可读
// ---------------------------------------------------------------------------

describe("derived 字段", () => {
  it("stats / allMastered 可读", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    session.initialize();
    expect(session.stats.total).toBe(4);
    expect(session.allMastered).toBe(false);
  });

  it("currentTypeDef / currentPoolItem / requiredStreak 在 currentQuestion 设置后非空", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(makeBank(), deps);
    session.initialize();
    expect(session.currentTypeDef).not.toBeNull();
    expect(session.currentPoolItem).toBeDefined();
    expect(session.requiredStreak).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// 填空答错后需重写（retryBlankOnWrong）
// ---------------------------------------------------------------------------

describe("填空答错后需重写（retryBlankOnWrong）", () => {
  const blankBank = () =>
    makeBank([q("word_1", "blank", "apple"), q("word_2", "blank", "banana")]);

  it("答错后点击继续清空作答进入重填，再答错仍循环，答对后才可下一题且不重复计入算法", () => {
    const { deps, flash } = makeDeps();
    const session = new QuizSession(blankBank(), deps);
    session.appState.settings.selectionMode = "sequential";
    session.appState.settings.retryBlankOnWrong = true;
    session.initialize();

    const firstId = session.currentQuestion!.id;
    const expectedAnswer = session.currentQuestion!.answer as string;

    // 1. 首次答错
    session.blankAnswerInputs = ["wrong"];
    session.submit();
    expect(session.showResult).toBe(true);
    expect(session.isCorrect).toBe(false);
    expect(session.needsBlankRetry).toBe(true);
    expect(session.canTreatAsCorrect).toBe(true);
    const roundAfterFirstWrong = session.appState.currentRound;
    expect(session.currentPoolItem?.hasEverMistaken).toBe(true);
    expect(session.currentPoolItem?.consecutiveCorrect).toBe(0);

    // 2. 点击「继续」→ 清空输入、仍在同一题、进入重填态
    session.advanceQuestionFlow();
    expect(session.currentQuestion?.id).toBe(firstId);
    expect(session.showResult).toBe(false);
    expect(session.flowKind).toBe("retrying");
    expect(session.secondaryAction).toBe("skip-retry");
    expect(session.needsBlankRetry).toBe(false);
    expect(session.blankAnswerInputs).toEqual([""]);
    expect(session.hasWorkInProgress).toBe(true);

    // 3. 重填再次答错 → 不推进轮次、次级动作保持为「跳过当前重写」（不可「视作正确」）、仍需继续重填
    session.blankAnswerInputs = ["still_wrong"];
    session.submit();
    expect(session.showResult).toBe(true);
    expect(session.isCorrect).toBe(false);
    expect(session.needsBlankRetry).toBe(true);
    expect(session.canTreatAsCorrect).toBe(false);
    expect(session.secondaryAction).toBe("skip-retry");
    expect(session.appState.currentRound).toBe(roundAfterFirstWrong);

    // 4. 再次点击「继续」并填对 → 亮绿、不增加 consecutiveCorrect、不推进轮次
    session.advanceQuestionFlow();
    expect(session.blankAnswerInputs).toEqual([""]);
    session.blankAnswerInputs = [expectedAnswer];
    session.submit();
    expect(session.showResult).toBe(true);
    expect(session.isCorrect).toBe(true);
    expect(session.needsBlankRetry).toBe(false);
    expect(session.appState.currentRound).toBe(roundAfterFirstWrong);
    expect(session.currentPoolItem?.consecutiveCorrect).toBe(0);
    expect(flash).toHaveBeenLastCalledWith("correct");

    // 5. 现在点击「下一题」才会换题
    session.advanceQuestionFlow();
    expect(session.currentQuestion?.id).not.toBe(firstId);
  });

  it("重填答对且开启 autoNextOnCorrect 时自动进入下一题", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(blankBank(), deps);
    session.appState.settings.retryBlankOnWrong = true;
    session.appState.settings.autoNextOnCorrect = true;
    session.initialize();

    const firstId = session.currentQuestion!.id;
    const expectedAnswer = session.currentQuestion!.answer as string;

    session.blankAnswerInputs = ["wrong"];
    session.submit();
    expect(session.needsBlankRetry).toBe(true);

    session.advanceQuestionFlow();
    session.blankAnswerInputs = [expectedAnswer];
    session.submit();

    expect(session.currentQuestion?.id).not.toBe(firstId);
    expect(session.showResult).toBe(false);
  });

  it("首次答错后点击「视作正确」不再要求重写，直接可下一题", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(blankBank(), deps);
    session.appState.settings.retryBlankOnWrong = true;
    session.initialize();

    const firstId = session.currentQuestion!.id;
    session.blankAnswerInputs = ["wrong"];
    session.submit();
    expect(session.needsBlankRetry).toBe(true);

    session.treatLastAnswerAsCorrect();
    expect(session.isCorrect).toBe(true);
    expect(session.needsBlankRetry).toBe(false);

    session.advanceQuestionFlow();
    expect(session.currentQuestion?.id).not.toBe(firstId);
  });

  it("答错后手动标熟直接跳到下一题，不会被重写拦截", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(blankBank(), deps);
    session.appState.settings.retryBlankOnWrong = true;
    session.initialize();

    const firstId = session.currentQuestion!.id;
    session.blankAnswerInputs = ["wrong"];
    session.submit();
    expect(session.needsBlankRetry).toBe(true);

    session.markCurrentAsMastered();
    expect(session.appState.masteredIds).toContain(firstId);
    expect(session.currentQuestion?.id).not.toBe(firstId);
  });

  it("重填再次答错后次级动作变为「跳过当前重写」，执行后直接进入下一题且不回滚首次答错记录", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(blankBank(), deps);
    session.appState.settings.selectionMode = "sequential";
    session.appState.settings.retryBlankOnWrong = true;
    session.initialize();

    const firstId = session.currentQuestion!.id;

    // 首次答错 → 进入重写 → 重填再答错
    session.blankAnswerInputs = ["wrong"];
    session.submit();
    const roundAfterFirstWrong = session.appState.currentRound;
    session.advanceQuestionFlow();
    session.blankAnswerInputs = ["still_wrong"];
    session.submit();

    expect(session.canTreatAsCorrect).toBe(false);
    expect(session.secondaryAction).toBe("skip-retry");

    // 跳过当前重写 → 直接切到下一题，且不回滚首次答错记录
    session.runSecondaryAction();
    expect(session.currentQuestion?.id).not.toBe(firstId);
    expect(session.showResult).toBe(false);
    expect(session.secondaryAction).toBe("none");
    expect(session.appState.currentRound).toBe(roundAfterFirstWrong);
    const firstPoolItem = session.appState.activePool.find(
      (item) => item.id === firstId,
    );
    expect(firstPoolItem?.hasEverMistaken).toBe(true);
    expect(firstPoolItem?.consecutiveCorrect).toBe(0);
  });

  it("重写输入页调用 skipBlankRetry 直接进入下一题且保留首次答错进度", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(blankBank(), deps);
    session.appState.settings.selectionMode = "sequential";
    session.appState.settings.retryBlankOnWrong = true;
    session.initialize();

    const firstId = session.currentQuestion!.id;

    // 首次作答态：无次级动作，skipBlankRetry 为空操作
    expect(session.secondaryAction).toBe("none");
    session.skipBlankRetry();
    expect(session.currentQuestion?.id).toBe(firstId);

    // 首次答错 → 次级动作是「视作正确」；点击「继续」进入重写输入页 → 变为「跳过当前重写」
    session.blankAnswerInputs = ["wrong"];
    session.submit();
    const roundAfterFirstWrong = session.appState.currentRound;
    expect(session.secondaryAction).toBe("treat-as-correct");
    session.advanceQuestionFlow();
    expect(session.flowKind).toBe("retrying");
    expect(session.secondaryAction).toBe("skip-retry");

    // 跳过当前重写 → 切到下一题，不回滚首次答错记录，不推进轮次
    session.skipBlankRetry();
    expect(session.secondaryAction).toBe("none");
    expect(session.showResult).toBe(false);
    expect(session.currentQuestion?.id).not.toBe(firstId);
    expect(session.appState.currentRound).toBe(roundAfterFirstWrong);
    const firstPoolItem = session.appState.activePool.find(
      (item) => item.id === firstId,
    );
    expect(firstPoolItem?.hasEverMistaken).toBe(true);
    expect(firstPoolItem?.consecutiveCorrect).toBe(0);
  });

  it("关闭开关时答错直接下一题（不进入重写）", () => {
    const { deps } = makeDeps();
    const session = new QuizSession(blankBank(), deps);
    session.appState.settings.retryBlankOnWrong = false;
    session.initialize();

    const firstId = session.currentQuestion!.id;
    session.blankAnswerInputs = ["wrong"];
    session.submit();
    expect(session.needsBlankRetry).toBe(false);

    session.advanceQuestionFlow();
    expect(session.currentQuestion?.id).not.toBe(firstId);
  });
});

describe("isSubmitCoolingDown", () => {
  it("切到下一题后的 0.5 秒内处于冷却态，满 0.5 秒后解除", () => {
    vi.useFakeTimers();
    try {
      const { deps } = makeDeps();
      const session = new QuizSession(makeBank(), deps);
      session.initialize();

      expect(session.isSubmitCoolingDown()).toBe(true);
      vi.advanceTimersByTime(SUBMIT_COOLDOWN_MS - 1);
      expect(session.isSubmitCoolingDown()).toBe(true);
      vi.advanceTimersByTime(1);
      expect(session.isSubmitCoolingDown()).toBe(false);

      session.selectNext();
      expect(session.isSubmitCoolingDown()).toBe(true);
      vi.advanceTimersByTime(SUBMIT_COOLDOWN_MS);
      expect(session.isSubmitCoolingDown()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("unmasterQuestion 与批量掌握 / 重学", () => {
  it("unmasterQuestion 移除已掌握记录与错误标记，并让题库从全部掌握态恢复出题", () => {
    const { deps } = makeDeps();
    const bank = makeBank([
      q("q1", "judgment", true),
      q("q2", "judgment", false),
    ]);
    const session = new QuizSession(bank, deps);
    session.initialize();

    session.masterQuestions(["q1", "q2"]);
    expect(session.allMastered).toBe(true);
    expect(session.currentQuestion).toBeNull();

    session.unmasterQuestion("q1");
    expect(session.appState.masteredIds).toEqual(["q2"]);
    expect(session.appState.masteredMistakes["q1"]).toBeUndefined();
    expect(session.allMastered).toBe(false);
    expect(session.currentQuestion?.id).toBe("q1");
    expect(session.appState.activePool.map((item) => item.id)).toContain("q1");
  });

  it("unmasterQuestions 批量清理多题的掌握状态", () => {
    const { deps } = makeDeps();
    const bank = makeBank([
      q("q1", "judgment", true),
      q("q2", "judgment", false),
      q("q3", "judgment", true),
    ]);
    const session = new QuizSession(bank, deps);
    session.initialize();

    session.masterQuestions(["q1", "q2", "q3"]);
    expect(session.appState.masteredIds).toHaveLength(3);

    session.unmasterQuestions(["q1", "q3"]);
    expect(session.appState.masteredIds).toEqual(["q2"]);
    expect(session.allMastered).toBe(false);
  });

  it("unmasterQuestions 命中当前屏上正在判分的题目时会刷新出题状态", () => {
    const { deps } = makeDeps();
    const bank = makeBank([
      q("q1", "judgment", true),
      q("q2", "judgment", false),
    ]);
    const session = new QuizSession(bank, deps);
    session.initialize();

    const currentId = session.currentQuestion!.id;
    session.selectedAnswers = [0];
    session.submit();
    expect(session.showResult).toBe(true);

    session.unmasterQuestions([currentId]);
    expect(session.showResult).toBe(false);
    expect(session.currentQuestion).not.toBeNull();
    expect(
      session.appState.activePool.some(
        (item) => item.id === session.currentQuestion!.id,
      ),
    ).toBe(true);
  });
});

describe("updateBank 与 judged / queued 状态收敛", () => {
  it("填空题追加同义词 + treatLastAnswerAsCorrect + updateBank 后保留 judged 正确反馈页与新答案", () => {
    const { deps } = makeDeps();
    const initialQuestions = [
      q("blank_1", "blank", "make progress"),
      q("blank_2", "blank", "hello"),
    ];
    const session = new QuizSession(makeBank(initialQuestions), deps);
    session.appState.settings.selectionMode = "sequential";
    // 设 1 次即掌握：验证即使当前题已从 activePool 移入 masteredIds，也不应跳过 judged 屏
    session.appState.settings.correctStreakToMaster = 1;
    session.initialize();

    expect(session.currentQuestion?.id).toBe("blank_1");
    session.blankAnswerInputs = ["achieve progress"];
    session.submit();
    expect(session.showResult).toBe(true);
    expect(session.isCorrect).toBe(false);

    // 模拟 confirmBlankSynonym：先保存同义词（触发后续 updateBank），同步调用 treatLastAnswerAsCorrect
    session.treatLastAnswerAsCorrect();
    expect(session.showResult).toBe(true);
    expect(session.isCorrect).toBe(true);
    expect(session.appState.masteredIds).toContain("blank_1");

    const updatedQuestions = [
      q("blank_1", "blank", "make progress = achieve progress"),
      q("blank_2", "blank", "hello"),
    ];
    session.updateBank(makeBank(updatedQuestions));

    expect(session.showResult).toBe(true);
    expect(session.isCorrect).toBe(true);
    expect(session.currentQuestion?.id).toBe("blank_1");
    expect(session.currentQuestion?.answer).toBe(
      "make progress = achieve progress",
    );
  });

  it("updateBank 会刷新已编辑的 queued 题目并剔除已删除的 queued 题目", () => {
    const { deps } = makeDeps();
    const initialQuestions = [
      q("q1", "judgment", true),
      q("q2", "judgment", false),
      q("q3", "judgment", true),
    ];
    const session = new QuizSession(makeBank(initialQuestions), deps);
    session.appState.settings.selectionMode = "sequential";
    session.initialize();
    const currentId = session.currentQuestion!.id;
    const queued = initialQuestions.filter((item) => item.id !== currentId);
    session.queueNewQuestions(queued);

    // 删除队列首题，编辑队列第二题
    const [deletedQ, editedQ] = queued;
    const nextQuestions = [
      initialQuestions.find((item) => item.id === currentId)!,
      { ...editedQ, question: "edited-queued-stem" },
    ];
    expect(deletedQ.id).not.toBe(editedQ.id);

    session.updateBank(makeBank(nextQuestions));

    expect(session.currentNewQuestion?.id).toBe(editedQ.id);
    expect(session.currentNewQuestion?.question).toBe("edited-queued-stem");
  });

  it("updateBank 在 judged 屏上选项数量变化（4 → 3）时重置为新题干并重建合法 shuffledOptions", () => {
    const { deps } = makeDeps();
    const initialQuestions = [
      q(
        "single_1",
        "single",
        [0],
        [{ text: "A" }, { text: "B" }, { text: "C" }, { text: "D" }],
      ),
      q("judgment_1", "judgment", true),
    ];
    const session = new QuizSession(makeBank(initialQuestions), deps);
    session.appState.settings.selectionMode = "sequential";
    session.initialize();

    expect(session.currentQuestion?.id).toBe("single_1");
    session.selectedAnswers = [3];
    session.submit();
    expect(session.showResult).toBe(true);
    expect(session.shuffledOptions).toHaveLength(4);

    // 4 个选项缩成 3 个选项
    const updatedQuestions = [
      q(
        "single_1",
        "single",
        [0],
        [{ text: "A'" }, { text: "B'" }, { text: "C'" }],
      ),
      q("judgment_1", "judgment", true),
    ];
    session.updateBank(makeBank(updatedQuestions));

    expect(session.showResult).toBe(false);
    expect(session.currentQuestion?.id).toBe("single_1");
    expect(session.shuffledOptions).toHaveLength(3);
    expect(
      session.shuffledOptions.map((opt) => opt.originalIndex).sort(),
    ).toEqual([0, 1, 2]);
    expect(session.selectedAnswers).toEqual([]);
  });

  it("updateBank 在填空题 retrying 阶段编辑题干/答案时保持 retrying 态，提交不二次计分", () => {
    const { deps } = makeDeps();
    const initialQuestions = [
      q("blank_1", "blank", "apple"),
      q("blank_2", "blank", "banana"),
    ];
    const session = new QuizSession(makeBank(initialQuestions), deps);
    session.appState.settings.selectionMode = "sequential";
    session.appState.settings.retryBlankOnWrong = true;
    session.initialize();

    expect(session.currentQuestion?.id).toBe("blank_1");
    session.blankAnswerInputs = ["wrong"];
    session.submit();
    const roundAfterFirstWrong = session.appState.currentRound;

    // 进入 retrying
    session.advanceQuestionFlow();
    expect(session.showResult).toBe(false);
    expect(session.hasWorkInProgress).toBe(true);

    // 编辑该填空题的答案
    const updatedQuestions = [
      q("blank_1", "blank", "apple = apples"),
      q("blank_2", "blank", "banana"),
    ];
    session.updateBank(makeBank(updatedQuestions));

    // 仍处于 retrying 态（未退化为 asking）
    expect(session.currentQuestion?.id).toBe("blank_1");
    expect(session.hasWorkInProgress).toBe(true);
    expect(loadStoredState(HASH).quizSession?.phase).toBe("retrying");

    // 填对提交：不重复推进 currentRound、不增加 consecutiveCorrect
    session.blankAnswerInputs = ["apples"];
    session.submit();
    expect(session.showResult).toBe(true);
    expect(session.isCorrect).toBe(true);
    expect(session.appState.currentRound).toBe(roundAfterFirstWrong);
    expect(session.currentPoolItem?.consecutiveCorrect).toBe(0);
  });
});

describe("handleAlgorithmChange 保护 judged / preview 与队列", () => {
  it("掌握后的 judged 屏切换 selectionMode 不打断判分页且保留 flow.queued 预告队列", () => {
    const { deps } = makeDeps();
    const questions = [
      q("q1", "judgment", true),
      q("q2", "judgment", true),
      q("q3", "judgment", true),
      q("q4", "judgment", true),
      q("q5", "judgment", true),
      q("q6", "judgment", true),
    ];
    const session = new QuizSession(makeBank(questions), deps);
    session.appState.settings.activePoolSize = 5;
    session.appState.settings.selectionMode = "sequential";
    session.appState.settings.correctStreakToMaster = 1;
    session.appState.settings.notifyNewQuestionInPool = true;
    session.initialize();

    const firstId = session.currentQuestion!.id;
    session.selectedAnswers = [0];
    session.submit();

    // q1 刚掌握（不在 activePool），q6 新入池进入 flow.queued
    expect(session.showResult).toBe(true);
    expect(session.appState.masteredIds).toContain(firstId);
    expect(session.currentNewQuestion?.id).toBe("q6");

    // 在 judged 屏修改 selectionMode 并 reconcile
    session.appState.settings.selectionMode = "random";
    session.handleAlgorithmChange();

    // 仍停留在 judged 屏，且 q6 预告队列未被丢弃
    expect(session.showResult).toBe(true);
    expect(session.currentQuestion?.id).toBe(firstId);
    expect(session.currentNewQuestion?.id).toBe("q6");

    // 点击下一题正常进入 q6 预告
    session.advanceQuestionFlow();
    expect(session.isPreviewingNewQuestion).toBe(true);
    expect(session.currentQuestion?.id).toBe("q6");
  });

  it("preview 屏切换 selectionMode 时保护当前预告题不被回流或打断", () => {
    const { deps } = makeDeps();
    const questions = [
      q("q1", "judgment", true),
      q("q2", "judgment", true),
      q("q3", "judgment", true),
      q("q4", "judgment", true),
      q("q5", "judgment", true),
      q("q6", "judgment", true),
    ];
    const session = new QuizSession(makeBank(questions), deps);
    session.appState.settings.activePoolSize = 5;
    session.appState.settings.selectionMode = "sequential";
    session.appState.settings.correctStreakToMaster = 1;
    session.appState.settings.notifyNewQuestionInPool = true;
    session.initialize();

    session.selectedAnswers = [0];
    session.submit();
    session.advanceQuestionFlow();
    expect(session.isPreviewingNewQuestion).toBe(true);
    expect(session.currentQuestion?.id).toBe("q6");

    // 预告题 q6 的 hasBeenShown=false，改设置不应把它回流并打断预告屏
    session.appState.settings.selectionMode = "random";
    session.handleAlgorithmChange();

    expect(session.isPreviewingNewQuestion).toBe(true);
    expect(session.currentQuestion?.id).toBe("q6");
    expect(session.appState.activePool.some((item) => item.id === "q6")).toBe(
      true,
    );
  });
});

describe("markAsMastered / masterQuestions 同步剔除 flow.queued 中的已掌握题", () => {
  it("标熟待预告队列里的题目后，推进流程不会再把它当作新题预告", () => {
    const { deps } = makeDeps();
    const questions = [
      q("q1", "judgment", true),
      q("q2", "judgment", false),
      q("q3", "judgment", true),
    ];
    const session = new QuizSession(makeBank(questions), deps);
    session.appState.settings.selectionMode = "sequential";
    session.initialize();

    const currentId = session.currentQuestion!.id;
    const queuedQ = questions.find((item) => item.id !== currentId)!;
    session.queueNewQuestions([queuedQ]);
    expect(session.currentNewQuestion?.id).toBe(queuedQ.id);

    session.markAsMastered(queuedQ.id);
    expect(session.currentNewQuestion).toBeNull();

    session.advanceQuestionFlow();
    expect(session.isPreviewingNewQuestion).toBe(false);
    expect(session.currentQuestion?.id).not.toBe(queuedQ.id);
  });

  it("批量 masterQuestions 同时标熟当前题与队列题时，不展示已掌握题的预告", () => {
    const { deps } = makeDeps();
    const questions = [
      q("q1", "judgment", true),
      q("q2", "judgment", false),
      q("q3", "judgment", true),
    ];
    const session = new QuizSession(makeBank(questions), deps);
    session.appState.settings.selectionMode = "sequential";
    session.initialize();

    const currentId = session.currentQuestion!.id;
    const queuedQ = questions.find((item) => item.id !== currentId)!;
    session.queueNewQuestions([queuedQ]);

    session.masterQuestions([currentId, queuedQ.id]);

    expect(session.isPreviewingNewQuestion).toBe(false);
    expect(session.currentNewQuestion).toBeNull();
    expect(session.currentQuestion?.id).not.toBe(currentId);
    expect(session.currentQuestion?.id).not.toBe(queuedQ.id);
  });
});

describe("focusBlankInputIfNeeded 与模态弹窗焦点保护", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("存在打开的 [role=dialog] 时不抢占焦点，弹窗关闭后恢复自动聚焦", async () => {
    const { deps } = makeDeps();
    const bank = makeBank([
      q("blank_1", "blank", "apple"),
      q("blank_2", "blank", "banana"),
    ]);
    const session = new QuizSession(bank, deps);

    const blankInput = document.createElement("input");
    blankInput.className = "blank-input";
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const dialogBtn = document.createElement("button");
    dialog.appendChild(dialogBtn);
    document.body.append(blankInput, dialog);

    dialogBtn.focus();
    expect(document.activeElement).toBe(dialogBtn);

    session.initialize();
    await tick();
    expect(document.activeElement).toBe(dialogBtn);

    // 移除弹窗后再次切题，恢复自动聚焦到填空输入框
    dialog.remove();
    session.selectNext();
    await tick();
    expect(document.activeElement).toBe(blankInput);
  });
});
