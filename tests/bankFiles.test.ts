import { describe, expect, it, vi } from "vitest";
import { BankImportSession } from "../src/features/bankFiles";
import type {
  ApplyStateResult,
  BankContentMatch,
  BankSummary,
  ImportBankResult,
  QuizSource,
} from "../src/source/types";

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
      async () => options.duplicateResult ?? { kind: "ok", id: "cloned" },
    ),
    duplicateBankWithState: vi.fn(
      async () => options.duplicateResult ?? { kind: "ok", id: "cloned" },
    ),
    applyStateToBank: vi.fn(async () => options.applyResult ?? { ok: true }),
    exportBank: vi.fn(async () => null),
  };
}

describe("bank file import session", () => {
  it("summarizes multiple imports and lists each ordinary failure", async () => {
    const source = createSource([
      { kind: "ok", id: "ok" },
      { kind: "quota" },
    ]);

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
