// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  BankImportSession,
  computeBankProgressPercent,
} from "@/features/bankFiles";
import { createDefaultBankSettings } from "@/bankSettings";
import { graduateDaysForSettings } from "@/features/memory/algorithm";
import { createDefaultMemorySettings } from "@/features/memory/settings";
import type { StoredState } from "@/types";
import type {
  ApplyStateResult,
  BankContentMatch,
  BankSummary,
  ImportBankResult,
  QuizSource,
} from "@/source/types";

const VALID_BANK_JSON = JSON.stringify({
  mode: "quiz",
  questions: [{ id: "q1", type: "judgment", question: "题 1", answer: true }],
});

function jsonFile(name: string, content = VALID_BANK_JSON): File {
  return new File([content], name, {
    type: "application/json",
  });
}

function createSource(
  importResults: ImportBankResult[],
  options: {
    applyResult?: ApplyStateResult;
    matches?: BankContentMatch[];
    duplicateResult?: ImportBankResult;
  } = {},
): QuizSource & {
  importBank: ReturnType<typeof vi.fn>;
  applyStateToBank: ReturnType<typeof vi.fn>;
  findBanksByContentHash: ReturnType<typeof vi.fn>;
  duplicateBankWithState: ReturnType<typeof vi.fn>;
} {
  const summaries: BankSummary[] = [
    {
      id: "0123456789abcdef",
      name: "既有题库",
      mode: "quiz",
      count: 1,
      addedAt: 0,
    },
  ];
  const queue = [...importResults];

  return {
    getActiveBank: () => null,
    subscribe: () => () => undefined,
    listBanks: () => summaries,
    setActiveBank: () => undefined,
    renameBank: () => undefined,
    updateBankQuestions: () => ({ ok: true }),
    removeBank: () => undefined,
    moveBanksToTop: () => undefined,
    importBank: vi.fn(async () => {
      const result = queue.shift();
      if (result === undefined) throw new Error("unexpected import");
      return result;
    }),
    findBanksByContentHash: vi.fn(async () => options.matches ?? []),
    duplicateBank: vi.fn(
      async () =>
        options.duplicateResult ?? ({ kind: "ok", id: "cloned" } as const),
    ),
    duplicateBankWithState: vi.fn(
      async () =>
        options.duplicateResult ?? ({ kind: "ok", id: "cloned" } as const),
    ),
    applyStateToBank: vi.fn(
      async () => options.applyResult ?? ({ ok: true } as const),
    ),
    exportBank: vi.fn(async () => null),
  };
}

describe("bank file import session", () => {
  it("summarizes multiple imports and lists each ordinary failure", async () => {
    const source = createSource([{ kind: "ok", id: "ok" }, { kind: "quota" }]);

    const session = await BankImportSession.create(source, [
      jsonFile("ok.json"),
      jsonFile("bad.json", '{"questions":[]}'),
      jsonFile("quota.json"),
    ]);
    const prompt = session.currentPrompt();

    expect(prompt.kind).toBe("summary");
    if (prompt.kind !== "summary") throw new Error("expected summary");
    expect(prompt.message.text).toContain("1 个成功，2 个失败。");
    expect(prompt.message.text).toContain("- bad.json：题库为空。");
    expect(prompt.message.text).toContain(
      "- quota.json：浏览器存储空间不足，无法导入。",
    );
  });

  it("progress-only with 0 matches reports error", async () => {
    const source = createSource([], { matches: [] });
    const code = "0123456789abcdef.eJxL";

    const session = await BankImportSession.createFromClipboard(
      source,
      async () => code,
    );
    const prompt = session.currentPrompt();
    expect(prompt.kind).toBe("summary");
    if (prompt.kind !== "summary") throw new Error("expected summary");
    expect(prompt.message.title).toBe("导入失败");
    expect(prompt.message.text).toContain("找不到与该进度匹配的题库");
  });

  it("progress-only with 1 untouched match applies directly without asking", async () => {
    const source = createSource([], {
      matches: [{ id: "bank-1", name: "既有题库", hasProgress: false }],
    });
    const code = "0123456789abcdef.eJxL";

    const session = await BankImportSession.createFromClipboard(
      source,
      async () => code,
    );
    const prompt = session.currentPrompt();
    expect(source.applyStateToBank).toHaveBeenCalledWith("bank-1", code);
    expect(prompt.kind).toBe("summary");
    if (prompt.kind !== "summary") throw new Error("expected summary");
    expect(prompt.message).toEqual({
      title: "导入成功",
      text: "已导入「既有题库」。",
    });
  });

  it("cancelling a single prompt dismisses silently without showing an error dialog", async () => {
    const source = createSource([], {
      matches: [{ id: "bank-1", name: "既有题库", hasProgress: true }],
    });
    const code = "0123456789abcdef.eJxL";

    const session = await BankImportSession.createFromClipboard(
      source,
      async () => code,
    );
    expect(session.currentPrompt().kind).toBe("overwrite");

    const next = await session.resolveOverwrite({ kind: "cancel" });
    expect(next).toEqual({ kind: "dismiss" });
  });

  it("progress-only with 1 touched match prompts and supports overwrite or create-new copy", async () => {
    const source = createSource([], {
      matches: [{ id: "bank-1", name: "既有题库", hasProgress: true }],
    });
    const code = "0123456789abcdef.eJxL";

    const session = await BankImportSession.createFromClipboard(
      source,
      async () => code,
    );
    let prompt = session.currentPrompt();
    expect(prompt.kind).toBe("overwrite");
    if (prompt.kind !== "overwrite") throw new Error("expected overwrite");
    expect(prompt.request.matches).toHaveLength(1);

    prompt = await session.resolveOverwrite({ kind: "create-new" });
    expect(source.duplicateBankWithState).toHaveBeenCalledWith("bank-1", code);
    expect(prompt.kind).toBe("summary");
  });

  it("progress-only with multiple matches always prompts even if all are untouched", async () => {
    const source = createSource([], {
      matches: [
        { id: "bank-1", name: "题库 A", hasProgress: false },
        { id: "bank-2", name: "题库 B", hasProgress: false },
      ],
    });
    const code = "0123456789abcdef.eJxL";

    const session = await BankImportSession.createFromClipboard(
      source,
      async () => code,
    );
    let prompt = session.currentPrompt();
    expect(prompt.kind).toBe("overwrite");
    if (prompt.kind !== "overwrite") throw new Error("expected overwrite");
    expect(prompt.request.matches).toHaveLength(2);

    prompt = await session.resolveOverwrite({
      kind: "overwrite",
      targetId: "bank-2",
    });
    expect(source.applyStateToBank).toHaveBeenCalledWith("bank-2", code);
    expect(prompt.kind).toBe("summary");
    if (prompt.kind !== "summary") throw new Error("expected summary");
    expect(prompt.message.text).toContain("题库 B");
  });

  it("progress-only JSON file applies directly when 1 untouched match exists", async () => {
    const source = createSource([], {
      matches: [{ id: "bank-1", name: "既有题库", hasProgress: false }],
    });
    const code = "0123456789abcdef.eJxL";
    const progressJson = JSON.stringify({
      mode: "quiz",
      title: "既有题库",
      state: code,
    });

    const session = await BankImportSession.create(source, [
      jsonFile("既有题库 进度 (50%).json", progressJson),
    ]);
    const prompt = session.currentPrompt();
    expect(source.applyStateToBank).toHaveBeenCalledWith("bank-1", code);
    expect(prompt.kind).toBe("summary");
    if (prompt.kind !== "summary") throw new Error("expected summary");
    expect(prompt.message).toEqual({
      title: "导入成功",
      text: "已导入「既有题库」。",
    });
  });

  it("progress-only JSON with touched match prompts and supports overwrite", async () => {
    const source = createSource([], {
      matches: [{ id: "bank-1", name: "既有题库", hasProgress: true }],
    });
    const code = "0123456789abcdef.eJxL";
    const progressJson = JSON.stringify({
      mode: "memory",
      title: "既有题库",
      state: code,
    });

    const session = await BankImportSession.create(source, [
      jsonFile("progress.json", progressJson),
    ]);
    let prompt = session.currentPrompt();
    expect(prompt.kind).toBe("overwrite");
    if (prompt.kind !== "overwrite") throw new Error("expected overwrite");
    expect(prompt.request.kind).toBe("progress-only");
    expect(prompt.request.stateStr).toBe(code);

    prompt = await session.resolveOverwrite({
      kind: "overwrite",
      targetId: "bank-1",
    });
    expect(source.applyStateToBank).toHaveBeenCalledWith("bank-1", code);
    expect(prompt.kind).toBe("summary");
  });

  it("progress-only JSON with invalid state format reports invalid error", async () => {
    const source = createSource([]);
    const session = await BankImportSession.create(source, [
      jsonFile(
        "bad-progress.json",
        JSON.stringify({ mode: "quiz", state: "not-a-valid-code" }),
      ),
    ]);
    const prompt = session.currentPrompt();
    expect(prompt.kind).toBe("summary");
    if (prompt.kind !== "summary") throw new Error("expected summary");
    expect(prompt.message.title).toBe("导入失败");
    expect(prompt.message.text).toContain("进度备份格式无效");
  });

  it("uses concise copy for a single successful file", async () => {
    const source = createSource([{ kind: "ok", id: "ok" }]);

    const session = await BankImportSession.create(source, [
      jsonFile("single.json"),
    ]);
    const prompt = session.currentPrompt();

    expect(prompt.kind).toBe("summary");
    if (prompt.kind !== "summary") throw new Error("expected summary");
    expect(prompt.message).toEqual({
      title: "导入成功",
      text: "已导入「single.json」。",
    });
  });

  it("imports clipboard text with a stable fallback bank name", async () => {
    const source = createSource([{ kind: "ok", id: "ok" }]);
    const readText = vi.fn(async () => VALID_BANK_JSON);

    const session = await BankImportSession.createFromClipboard(
      source,
      readText,
    );
    const prompt = session.currentPrompt();

    expect(readText).toHaveBeenCalledOnce();
    expect(source.importBank).toHaveBeenCalledWith(
      "剪贴板题库",
      VALID_BANK_JSON,
    );
    expect(prompt.kind).toBe("summary");
    if (prompt.kind !== "summary") throw new Error("expected summary");
    expect(prompt.message).toEqual({
      title: "导入成功",
      text: "已导入「剪贴板内容」。",
    });
  });

  it("reports an empty clipboard without calling importBank", async () => {
    const source = createSource([]);
    const readText = vi.fn(async () => " \n ");

    const session = await BankImportSession.createFromClipboard(
      source,
      readText,
    );
    const prompt = session.currentPrompt();

    expect(source.importBank).not.toHaveBeenCalled();
    expect(prompt.kind).toBe("summary");
    if (prompt.kind !== "summary") throw new Error("expected summary");
    expect(prompt.message.title).toBe("导入失败");
    expect(prompt.message.text).toContain("剪贴板为空。");
  });

  it("reports clipboard read failures without calling importBank", async () => {
    const source = createSource([]);
    const readText = vi.fn(async () => {
      throw new Error("permission denied");
    });

    const session = await BankImportSession.createFromClipboard(
      source,
      readText,
    );
    const prompt = session.currentPrompt();

    expect(source.importBank).not.toHaveBeenCalled();
    expect(prompt.kind).toBe("summary");
    if (prompt.kind !== "summary") throw new Error("expected summary");
    expect(prompt.message.title).toBe("导入失败");
    expect(prompt.message.text).toContain("读取剪贴板失败：permission denied");
  });
});

describe("computeBankProgressPercent", () => {
  function emptyStoredState(): StoredState {
    return {
      activePool: [],
      masteredIds: [],
      masteredMistakes: {},
      currentRound: 0,
      filterType: "all",
      settings: createDefaultBankSettings(),
      ui: { progressFocused: false, showPool: false },
    };
  }

  it("returns 0 for empty question list", () => {
    expect(computeBankProgressPercent("quiz", [], emptyStoredState())).toBe(0);
    expect(computeBankProgressPercent("memory", [], emptyStoredState())).toBe(
      0,
    );
  });

  it("quiz mode includes activePool items weighted by remaining streak level", () => {
    const questions = [{ id: "q1" }, { id: "q2" }, { id: "q3" }, { id: "q4" }];
    const state = emptyStoredState();
    state.settings.correctStreakToMaster = 3;
    state.settings.correctStreakAfterMistake = 4;
    state.masteredIds = ["q1"];
    // maxLevel = 4:
    // q2: required=3, consecutive=2 -> level=1 -> weight = (4-1)/4 = 0.75
    // q3: required=3, consecutive=0 -> level=3 -> weight = (4-3)/4 = 0.25
    // q4: untouched -> 0
    // total = (1 + 0.75 + 0.25 + 0) / 4 = 0.5 -> 50%
    state.activePool = [
      {
        id: "q2",
        consecutiveCorrect: 2,
        hasEverMistaken: false,
        hasBeenShown: true,
        lastSelectedRound: 0,
      },
      {
        id: "q3",
        consecutiveCorrect: 0,
        hasEverMistaken: false,
        hasBeenShown: true,
        lastSelectedRound: 0,
      },
    ];

    expect(computeBankProgressPercent("quiz", questions, state)).toBe(50);
  });

  it("memory mode weights reviewing cards by FSRS stability bucket and ignores learning cards", () => {
    const memSettings = createDefaultMemorySettings();
    const graduateDays = graduateDaysForSettings(
      memSettings.graduateReviews,
      memSettings.targetRetention,
    );
    const questions = [{ id: "m1" }, { id: "m2" }, { id: "m3" }, { id: "m4" }];
    const state = emptyStoredState();
    state.memory = {
      settings: memSettings,
      progress: {
        // mastered -> 1
        m1: {
          state: "mastered",
          level: 0,
          streak: 0,
          nextDue: 0,
          lapses: 0,
        },
        // reviewing with high stability (ratio ~= 1) -> level 1 -> weight 6/7
        m2: {
          state: "reviewing",
          level: 4,
          streak: 0,
          nextDue: 0,
          lapses: 0,
          stability: graduateDays,
        },
        // reviewing just graduated (S = 1, ratio = 0) -> level 6 -> weight 1/7
        m3: {
          state: "reviewing",
          level: 1,
          streak: 0,
          nextDue: 0,
          lapses: 0,
          stability: 1,
        },
        // learning -> level 7 -> weight 0
        m4: {
          state: "learning",
          level: 0,
          streak: 2,
          nextDue: 0,
          lapses: 0,
        },
      },
    };
    // total = (1 + 6/7 + 1/7 + 0) / 4 = 2 / 4 = 0.5 -> 50%
    expect(computeBankProgressPercent("memory", questions, state)).toBe(50);
  });
});
