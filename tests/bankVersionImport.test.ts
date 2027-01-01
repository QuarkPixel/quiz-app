/**
 * AI 修改题库 / 导入新版本：
 *   - 纯逻辑：`analyzeBankVersionImport`（新增 / 保留 / 移除 / 相似度 / 模式校验 / 代码块提取）
 *   - 进度清理：`pruneRemovedQuestionIdsFromState`（刷题与记忆两种模式的进度与会话）
 *   - 剪贴板文本：`buildBankEditClipboardText`（附带 Prompt 与纯 JSON，且不含 state）
 *   - 组件交互：`BankVersionImportDialog`（粘贴分析、红字提示、相似度、双击确认导入）
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import {
  analyzeBankVersionImport,
  applyBankVersionImport,
  pruneRemovedQuestionIdsFromState,
  type BankVersionAnalysis,
} from "@/features/overview/bankVersionImport";
import { deleteOverviewQuestion } from "@/features/overview/questionMutations";
import { buildBankEditClipboardText } from "@/features/bankPrompts";
import { BankStore } from "@/source/bankStore";
import { loadStoredState, saveState } from "@/store";
import BankVersionImportDialog from "@/components/overview/BankVersionImportDialog.svelte";
import {
  makeJudgmentQuestion,
  makeMemoryQuestion,
  makeStoredState,
} from "./helpers/fixtures";
import type {
  ExamQuestion,
  MemoryQuestion,
  Question,
  StoredState,
} from "@/types";

describe("analyzeBankVersionImport", () => {
  it("准确区分新增、保留（含内容修改）与移除题目，并计算 ID 相似度", () => {
    const current: MemoryQuestion[] = [
      makeMemoryQuestion("m1", { question: "旧题1", answer: "答案1" }),
      makeMemoryQuestion("m2", { question: "旧题2", answer: "答案2" }),
      makeMemoryQuestion("m3", { question: "旧题3", answer: "答案3" }),
    ];
    const state: StoredState = makeStoredState({
      masteredIds: ["m1"],
      memory: {
        progress: {
          m1: { state: "mastered", level: 0, streak: 0, nextDue: 0, lapses: 0 },
          m3: { state: "learning", level: 0, streak: 1, nextDue: 0, lapses: 0 },
        },
        settings: {
          graduateReviews: 4,
          targetRetention: 0.9,
          roundTarget: 5,
          lockRoundPool: false,
        },
      },
    });

    const rawText = [
      "已按要求更新：",
      "```json",
      JSON.stringify({
        mode: "memory",
        title: "示例",
        questions: [
          { id: "m1", question: "旧题1（润色）", answer: "答案1" },
          { id: "m2", question: "旧题2", answer: "答案2" },
          { id: "m4", question: "新题4", answer: "答案4" },
        ],
      }),
      "```",
    ].join("\n");

    const result = analyzeBankVersionImport({
      mode: "memory",
      currentQuestions: current,
      currentState: state,
      rawText,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.added.map((q) => q.id)).toEqual(["m4"]);
    expect(result.kept.map((q) => q.id)).toEqual(["m1", "m2"]);
    expect(result.keptModifiedCount).toBe(1);
    expect(result.removed.map((q) => q.id)).toEqual(["m3"]);
    expect(result.removedWithProgressCount).toBe(1);
    // 交集 2（m1, m2），并集 4（m1, m2, m3, m4）→ 50%
    expect(result.similarity).toBe(50);
  });

  it("ID 完全一致时相似度为 100%，模式不匹配时返回错误", () => {
    const current: Question[] = [
      makeJudgmentQuestion("q1", true, { question: "题1" }),
      makeJudgmentQuestion("q2", true, { question: "题2" }),
    ];

    const sameIds = analyzeBankVersionImport({
      mode: "quiz",
      currentQuestions: current,
      currentState: makeStoredState(),
      rawText: JSON.stringify({
        mode: "quiz",
        questions: [
          { id: "q1", type: "judgment", question: "题1改", answer: false },
          { id: "q2", type: "judgment", question: "题2", answer: true },
        ],
      }),
    });
    expect(sameIds.ok).toBe(true);
    if (sameIds.ok) {
      expect(sameIds.similarity).toBe(100);
      expect(sameIds.keptModifiedCount).toBe(1);
    }

    const wrongMode = analyzeBankVersionImport({
      mode: "quiz",
      currentQuestions: current,
      currentState: makeStoredState(),
      rawText: JSON.stringify({
        mode: "memory",
        questions: [{ id: "q1", question: "题1", answer: "答案" }],
      }),
    });
    expect(wrongMode.ok).toBe(false);
    if (!wrongMode.ok) {
      expect(wrongMode.errors[0]).toContain("模式不匹配");
    }
  });

  it("考试模式：识别答卷记录中的题目进度并在清理时裁剪 exam 状态", () => {
    const current: ExamQuestion[] = [
      { id: "e1", type: "judgment", question: "题1", answer: true },
      { id: "e2", type: "subjective", question: "题2", score: 10 },
    ];
    const state = makeStoredState({
      exam: {
        defaultConfig: { durationMinutes: 60, targetMaxScore: null },
        records: [
          {
            id: "rec1",
            startedAt: 100,
            submittedAt: 200,
            finishedAt: 300,
            config: { durationMinutes: 60, targetMaxScore: null },
            answers: { e1: true, e2: "作答" },
            markedIds: ["e2"],
            highlights: {},
            grades: {
              e1: { status: "correct", score: 1, maxScore: 1, source: "auto" },
              e2: {
                status: "pending",
                score: 0,
                maxScore: 10,
                source: "manual",
              },
            },
            currentId: "e2",
            timeUpPrompted: false,
            elapsedMs: 100,
          },
        ],
      },
    });

    const analyzed = analyzeBankVersionImport({
      mode: "exam",
      currentQuestions: current,
      currentState: state,
      rawText: JSON.stringify({
        mode: "exam",
        questions: [
          { id: "e1", type: "judgment", question: "题1（改）", answer: true },
          { id: "e3", type: "subjective", question: "题3" },
        ],
      }),
    });
    expect(analyzed.ok).toBe(true);
    if (!analyzed.ok) return;
    expect(analyzed.removed).toEqual([
      { id: "e2", question: "题2", hasProgress: true },
    ]);
    expect(analyzed.removedWithProgressCount).toBe(1);

    const pruned = pruneRemovedQuestionIdsFromState(
      state,
      new Set(["e1", "e3"]),
    );
    expect(pruned.exam?.records[0].answers).toEqual({ e1: true });
    expect(pruned.exam?.records[0].markedIds).toEqual([]);
    expect(pruned.exam?.records[0].currentId).toBeNull();
    expect(Object.keys(pruned.exam?.records[0].grades ?? {})).toEqual(["e1"]);
  });
});

describe("pruneRemovedQuestionIdsFromState", () => {
  it("清理刷题与记忆模式中被移除题号的进度与会话残留，保留有效题号", () => {
    const state: StoredState = makeStoredState({
      masteredIds: ["q1", "q2"],
      masteredMistakes: { q1: true, q2: true },
      activePool: [
        {
          id: "q3",
          consecutiveCorrect: 1,
          hasEverMistaken: false,
          hasBeenShown: true,
          lastSelectedRound: 1,
        },
        {
          id: "q4",
          consecutiveCorrect: 0,
          hasEverMistaken: true,
          hasBeenShown: true,
          lastSelectedRound: 2,
        },
      ],
      quizSession: {
        phase: "asking",
        currentId: "q4",
        selectedAnswers: [],
        blankAnswerInputs: [],
        optionOrder: [],
        lastAskedId: "q3",
        rev: 1,
      },
      memory: {
        progress: {
          q1: { state: "mastered", level: 0, streak: 0, nextDue: 0, lapses: 0 },
          q2: { state: "learning", level: 0, streak: 1, nextDue: 0, lapses: 0 },
        },
        settings: {
          graduateReviews: 4,
          targetRetention: 0.9,
          roundTarget: 5,
          lockRoundPool: false,
        },
        sessions: {
          learning: {
            id: "r1",
            day: 20260101,
            round: {
              goal: 2,
              cardIds: ["q1", "q2"],
              masteredIds: ["q1"],
              answers: 1,
            },
            queue: ["q2"],
            currentId: "q2",
            answered: false,
            rev: 1,
          },
        },
      },
    });

    const pruned = pruneRemovedQuestionIdsFromState(
      state,
      new Set(["q1", "q3"]),
    );
    expect(pruned.masteredIds).toEqual(["q1"]);
    expect(pruned.masteredMistakes).toEqual({ q1: true });
    expect(pruned.activePool.map((i) => i.id)).toEqual(["q3"]);
    // currentId=q4 被移除，屏上会话被清空
    expect(pruned.quizSession).toBeUndefined();
    expect(Object.keys(pruned.memory!.progress)).toEqual(["q1"]);
    expect(pruned.memory!.sessions?.learning?.round.cardIds).toEqual(["q1"]);
    expect(pruned.memory!.sessions?.learning?.round.goal).toBe(1);
    expect(pruned.memory!.sessions?.learning?.currentId).toBeNull();
  });

  it("保留题目改型或选项数量变化时清理不兼容的 quizSession，兼容时原样保留", () => {
    const state: StoredState = makeStoredState({
      activePool: [
        {
          id: "q1",
          consecutiveCorrect: 0,
          hasEverMistaken: false,
          hasBeenShown: true,
          lastSelectedRound: 1,
        },
      ],
      quizSession: {
        phase: "judged",
        correct: false,
        currentId: "q1",
        selectedAnswers: [1],
        blankAnswerInputs: [],
        optionOrder: [0, 1, 2],
        rev: 2,
      },
    });

    // 同 ID 改为 blank → 不兼容，清空 quizSession
    const blankMap = new Map<string, Question>([
      ["q1", { id: "q1", type: "blank", question: "改为填空", answer: "ans" }],
    ]);
    const prunedOnTypeChange = pruneRemovedQuestionIdsFromState(
      state,
      new Set(["q1"]),
      blankMap,
    );
    expect(prunedOnTypeChange.quizSession).toBeUndefined();

    // 同 ID 仍为 single 且选项数量一致（仅改文案）→ 兼容，原样保留
    const sameShapeMap = new Map<string, Question>([
      [
        "q1",
        {
          id: "q1",
          type: "single",
          question: "文案润色",
          options: [{ text: "A1" }, { text: "B1" }, { text: "C1" }],
          answer: [0],
        },
      ],
    ]);
    const kept = pruneRemovedQuestionIdsFromState(
      state,
      new Set(["q1"]),
      sameShapeMap,
    );
    expect(kept).toBe(state);
    expect(kept.quizSession).toEqual(state.quizSession);
  });
});

describe("buildBankEditClipboardText & applyBankVersionImport", () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("复制文本不含 state，附带 Prompt 时包含字段与 id 保留说明", async () => {
    const questions = [
      makeMemoryQuestion("m1", { question: "Q1", answer: "A1" }),
    ];
    const withPrompt = await buildBankEditClipboardText({
      mode: "memory",
      title: "测试记忆库",
      questions,
      includePrompt: true,
    });
    expect(withPrompt).toContain("id");
    expect(withPrompt).toContain('"mode": "memory"');
    expect(withPrompt).not.toContain('"state"');

    const jsonOnly = await buildBankEditClipboardText({
      mode: "memory",
      title: "测试记忆库",
      questions,
      includePrompt: false,
    });
    expect(() => JSON.parse(jsonOnly)).not.toThrow();
    expect(jsonOnly).not.toContain("字段说明");
  });

  it("applyBankVersionImport 更新题库并同步清理已移除题目的进度", async () => {
    const store = new BankStore();
    const imported = await store.importBank(
      "原库",
      JSON.stringify({
        mode: "memory",
        questions: [
          { id: "m1", question: "一", answer: "1" },
          { id: "m2", question: "二", answer: "2" },
        ],
      }),
    );
    expect(imported.kind).toBe("ok");
    if (imported.kind !== "ok") return;

    saveState(
      imported.id,
      makeStoredState({
        masteredIds: ["m1", "m2"],
        memory: {
          progress: {
            m1: {
              state: "mastered",
              level: 0,
              streak: 0,
              nextDue: 0,
              lapses: 0,
            },
            m2: {
              state: "mastered",
              level: 0,
              streak: 0,
              nextDue: 0,
              lapses: 0,
            },
          },
          settings: {
            graduateReviews: 4,
            targetRetention: 0.9,
            roundTarget: 5,
            lockRoundPool: false,
          },
        },
      }),
    );

    const bank = store.getActiveBank()!;
    const analysis = analyzeBankVersionImport({
      mode: "memory",
      currentQuestions: bank.questions,
      currentState: loadStoredState(imported.id),
      rawText: JSON.stringify({
        mode: "memory",
        questions: [
          { id: "m1", question: "一（改）", answer: "1" },
          { id: "m3", question: "三", answer: "3" },
        ],
      }),
    });
    expect(analysis.ok).toBe(true);
    if (!analysis.ok) return;

    const err = await applyBankVersionImport({
      source: store,
      bankId: imported.id,
      analysis,
      noun: "卡片",
      backupOriginal: true,
    });
    expect(err).toBeNull();

    const updatedBank = store.getActiveBank()!;
    expect(updatedBank.questions.map((q) => q.id)).toEqual(["m1", "m3"]);
    const updatedState = loadStoredState(imported.id);
    expect(updatedState.masteredIds).toEqual(["m1"]);
    expect(Object.keys(updatedState.memory?.progress ?? {})).toEqual(["m1"]);

    // 勾选备份副本后，列表中应多出「原库（副本）」且保留原题与原进度
    const backup = store.listBanks().find((b) => b.name === "原库（副本）");
    expect(backup).toBeDefined();
    expect(backup!.count).toBe(2);
    expect(loadStoredState(backup!.id).masteredIds).toEqual(["m1", "m2"]);
    store.dispose();
  });

  it("deleteOverviewQuestion 删除单题时同步清理对应进度", async () => {
    const store = new BankStore();
    const imported = await store.importBank(
      "原库",
      JSON.stringify({
        mode: "memory",
        questions: [
          { id: "m1", question: "一", answer: "1" },
          { id: "m2", question: "二", answer: "2" },
        ],
      }),
    );
    expect(imported.kind).toBe("ok");
    if (imported.kind !== "ok") return;

    saveState(
      imported.id,
      makeStoredState({
        masteredIds: ["m1", "m2"],
        memory: {
          progress: {
            m1: {
              state: "mastered",
              level: 0,
              streak: 0,
              nextDue: 0,
              lapses: 0,
            },
            m2: {
              state: "mastered",
              level: 0,
              streak: 0,
              nextDue: 0,
              lapses: 0,
            },
          },
          settings: {
            graduateReviews: 4,
            targetRetention: 0.9,
            roundTarget: 5,
            lockRoundPool: false,
          },
        },
      }),
    );

    const bank = store.getActiveBank()!;
    expect(bank.mode).toBe("memory");
    if (bank.mode !== "memory") return;
    const err = deleteOverviewQuestion({
      source: store,
      bankId: imported.id,
      questions: bank.questions,
      id: "m2",
      noun: "卡片",
    });
    expect(err).toBeNull();

    const updatedState = loadStoredState(imported.id);
    expect(updatedState.masteredIds).toEqual(["m1"]);
    expect(Object.keys(updatedState.memory?.progress ?? {})).toEqual(["m1"]);
    store.dispose();
  });
});

describe("BankVersionImportDialog 组件交互", () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    document.body.innerHTML = "";
  });

  it("粘贴新版本后展示增删改分析、红字提示、相似度，并需双击确认才触发导入", async () => {
    const onConfirmImport = vi.fn(
      (
        _analysis: Extract<BankVersionAnalysis, { ok: true }>,
        _options: { backupOriginal: boolean },
      ) => null,
    );
    const onOpenChange = vi.fn();

    const host = document.createElement("div");
    document.body.appendChild(host);
    const instance = mount(BankVersionImportDialog, {
      target: host,
      props: {
        open: true,
        onOpenChange,
        mode: "memory",
        bankTitle: "记忆库",
        currentQuestions: [
          makeMemoryQuestion("m1", { question: "第一题", answer: "A1" }),
          makeMemoryQuestion("m2", { question: "第二题", answer: "A2" }),
        ],
        currentState: makeStoredState({
          masteredIds: ["m2"],
        }),
        onConfirmImport,
      },
    });
    flushSync();
    cleanup = () => {
      void unmount(instance);
      host.remove();
    };

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const confirmBtn = [
      ...dialog.querySelectorAll<HTMLButtonElement>("button"),
    ].find((b) => b.textContent?.includes("确认导入"))!;
    expect(confirmBtn.disabled).toBe(true);

    const textarea = dialog.querySelector<HTMLTextAreaElement>(
      "#bank-version-import-input",
    )!;
    textarea.value = JSON.stringify({
      mode: "memory",
      questions: [
        { id: "m1", question: "第一题（新）", answer: "A1" },
        { id: "m3", question: "第三题", answer: "A3" },
      ],
    });
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    expect(dialog.textContent).toContain("对应进度将直接丢弃");
    expect(
      dialog
        .querySelector('[data-testid="bank-version-similarity"]')
        ?.textContent?.trim(),
    ).toBe("33%");
    expect(confirmBtn.disabled).toBe(false);

    // 第一次点击进入二次确认态，不提交
    confirmBtn.click();
    flushSync();
    expect(onConfirmImport).not.toHaveBeenCalled();
    expect(confirmBtn.textContent).toContain("再次点击确认导入");

    // 第二次点击正式提交并关窗
    confirmBtn.click();
    await vi.waitFor(() => {
      expect(onConfirmImport).toHaveBeenCalledTimes(1);
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });
});
