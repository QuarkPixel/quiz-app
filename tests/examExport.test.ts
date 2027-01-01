import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildExamAiGradingClipboardText,
  parseAiGradesJson,
} from "@/features/exam/exportData";
import {
  exportExamToPrint,
  formatExamPrintTitle,
  sanitizePrintFilename,
} from "@/features/exam/exportPrint";
import { summarizeAttemptScores } from "@/features/exam/scoring";
import { DEFAULT_EXAM_SETTINGS } from "@/features/exam/settings";
import {
  createEmptyExamStoredState,
  createExamAttempt,
  submitExamAttempt,
} from "@/features/exam/state";
import { exportProgress, importProgress } from "@/features/importExport";
import { createEmptyStoredState } from "@/store";
import type { ExamQuestion } from "@/types";

const QUESTIONS: ExamQuestion[] = [
  { id: "q1", type: "judgment", question: "1 + 1 = 2", answer: true, score: 2 },
  {
    id: "q2",
    type: "subjective",
    question: "简述 TCP 三次握手",
    answer: "SYN / SYN-ACK / ACK",
    score: 10,
  },
];

const TEST_HASH = "0123456789abcdef";

describe("parseAiGradesJson", () => {
  it("parses all 4 supported JSON shapes and rounds/clamps scores", () => {
    // 1. { grades: [{ id, score }] }
    const res1 = parseAiGradesJson(
      JSON.stringify({
        grades: [
          { id: "q1", score: 2.8 }, // clamped to 2
          { id: "q2", score: 7.46 }, // rounded to 7.5
          { id: "unknown", score: 5 },
        ],
      }),
      QUESTIONS,
    );
    expect(res1).toEqual({
      ok: true,
      scores: { q1: 2, q2: 7.5 },
      skipped: ["unknown"],
    });

    // 2. { grades: { [id]: score } }
    const res2 = parseAiGradesJson(
      JSON.stringify({ grades: { q1: -3, q2: 8.14 } }),
      QUESTIONS,
    );
    expect(res2).toEqual({
      ok: true,
      scores: { q1: 0, q2: 8.1 },
      skipped: [],
    });

    // 3. [{ id, score }]
    const res3 = parseAiGradesJson(
      JSON.stringify([{ id: "q2", score: 9 }]),
      QUESTIONS,
    );
    expect(res3).toEqual({
      ok: true,
      scores: { q2: 9 },
      skipped: [],
    });

    // 4. { [id]: score }
    const res4 = parseAiGradesJson(
      JSON.stringify({ q1: 1, q2: 6.5 }),
      QUESTIONS,
    );
    expect(res4).toEqual({
      ok: true,
      scores: { q1: 1, q2: 6.5 },
      skipped: [],
    });
  });

  it("extracts JSON from markdown code fences and surrounding prose", () => {
    const raw = [
      "以下是批改结果：",
      "```json",
      '{ "grades": [{ "id": "q2", "score": 8.5, "comment": "完整" }] }',
      "```",
      "如有疑问请告知。",
    ].join("\n");
    const res = parseAiGradesJson(raw, QUESTIONS);
    expect(res).toEqual({
      ok: true,
      scores: { q2: 8.5 },
      skipped: [],
    });
  });

  it("returns descriptive errors on empty, invalid, or unmatched inputs", () => {
    expect(parseAiGradesJson("   ", QUESTIONS).ok).toBe(false);
    expect(parseAiGradesJson("not json at all", QUESTIONS).ok).toBe(false);
    expect(parseAiGradesJson('"plain string"', QUESTIONS).ok).toBe(false);
    expect(parseAiGradesJson('{"grades": []}', QUESTIONS)).toEqual({
      ok: false,
      error: "未找到有效的题目分数。",
    });
    expect(parseAiGradesJson('{"grades": {"nope": 5}}', QUESTIONS)).toEqual({
      ok: false,
      error: "未匹配到当前试卷中的任何题目 ID。",
    });
  });
});

describe("buildExamAiGradingClipboardText", () => {
  it("includes question ids and grading instructions", () => {
    const attempt = createExamAttempt({
      questions: QUESTIONS,
      config: DEFAULT_EXAM_SETTINGS,
      now: 1000,
      id: "att_clip",
    });
    const record = submitExamAttempt(attempt, QUESTIONS, 2000);
    const summary = summarizeAttemptScores(QUESTIONS, record.grades, null);
    const text = buildExamAiGradingClipboardText({
      title: "网络模拟卷",
      questions: QUESTIONS,
      attempt: record,
      summary,
    });
    expect(text).toContain("id: `q1`");
    expect(text).toContain("id: `q2`");
    expect(text).toContain("## 批改指令");
    expect(text).toContain('"grades"');
  });
});

describe("exportPrint helpers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("sanitizes filenames and formats exam print title", () => {
    expect(sanitizePrintFilename('  foo/bar:baz*?"<>|  ')).toBe("foo-bar-baz");
    expect(sanitizePrintFilename("---...")).toBe("");

    const ts = new Date(2026, 3, 19, 14, 30).getTime();
    expect(formatExamPrintTitle("期中/模拟", ts)).toBe(
      "期中-模拟-考试答卷-20260419-1430",
    );
    expect(formatExamPrintTitle("///", ts)).toBe("考试答卷-20260419-1430");
  });

  it("sets document.title, triggers window.print, and restores on afterprint or timeout", async () => {
    document.title = "原标题";
    const originalPrint = window.print;
    const printSpy = vi.fn();
    Object.defineProperty(window, "print", {
      value: printSpy,
      configurable: true,
      writable: true,
    });

    try {
      exportExamToPrint("期中:试卷");
      expect(document.title).toBe("期中-试卷");

      await Promise.resolve();
      expect(printSpy).toHaveBeenCalledTimes(1);

      window.dispatchEvent(new Event("afterprint"));
      expect(document.title).toBe("原标题");

      // 兜底定时器恢复
      exportExamToPrint("期末试卷");
      expect(document.title).toBe("期末试卷");
      await Promise.resolve();
      vi.advanceTimersByTime(60_000);
      expect(document.title).toBe("原标题");
    } finally {
      Object.defineProperty(window, "print", {
        value: originalPrint,
        configurable: true,
        writable: true,
      });
    }
  });
});

describe("importExport for exam mode", () => {
  it("exports an untouched exam bank (state.exam === undefined) as mode: 'exam' when mode is passed", async () => {
    const empty = createEmptyStoredState();
    expect(empty.exam).toBeUndefined();

    const encoded = await exportProgress(empty, TEST_HASH, QUESTIONS, "exam");
    const decoded = await importProgress(encoded, TEST_HASH, QUESTIONS, {
      verifyHash: true,
      expectedMode: "exam",
    });
    expect(decoded.exam).toEqual(createEmptyExamStoredState());
  });

  it("strips activeAttempt on export and prunes orphaned question IDs on import", async () => {
    const extendedQuestions: ExamQuestion[] = [
      ...QUESTIONS,
      { id: "q_removed", type: "judgment", question: "old", answer: true },
    ];
    const active = createExamAttempt({
      questions: extendedQuestions,
      config: DEFAULT_EXAM_SETTINGS,
      now: 1000,
      id: "att_live",
    });
    const record = submitExamAttempt(
      {
        ...createExamAttempt({
          questions: extendedQuestions,
          config: DEFAULT_EXAM_SETTINGS,
          now: 500,
          id: "rec_1",
        }),
        answers: { q1: true, q_removed: true },
        markedIds: ["q1", "q_removed"],
      },
      extendedQuestions,
      900,
    );

    const state = {
      ...createEmptyStoredState(),
      exam: {
        activeAttempt: active,
        records: [record],
        defaultConfig: { durationMinutes: 45, targetMaxScore: 100 },
        autoNextOnSelection: true,
      },
    };

    const encoded = await exportProgress(
      state,
      TEST_HASH,
      extendedQuestions,
      "exam",
    );
    // 导入到删掉了 q_removed 的题库（不校验 hash 以模拟题库微调场景）
    const decoded = await importProgress(encoded, TEST_HASH, QUESTIONS, {
      verifyHash: false,
      expectedMode: "exam",
    });

    expect(decoded.exam?.activeAttempt).toBeUndefined();
    expect(decoded.exam?.records).toHaveLength(1);
    expect(decoded.exam?.records[0].answers).toEqual({ q1: true });
    expect(decoded.exam?.records[0].markedIds).toEqual(["q1"]);
    expect(Object.keys(decoded.exam?.records[0].grades ?? {})).toEqual([
      "q1",
      "q2",
    ]);
    expect(decoded.exam?.autoNextOnSelection).toBe(true);
  });
});
