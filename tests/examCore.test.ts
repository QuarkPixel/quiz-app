// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseBankFileJson } from "@/lib/bankFile";
import { validateExamQuestions } from "@/lib/validateQuestions";
import { buildExamMarkdown } from "@/features/exam/exportData";
import { formatExamQuestionCopyText } from "@/features/exam/format";
import {
  addHighlight,
  getHighlightsForTarget,
  removeHighlight,
  toggleHighlight,
} from "@/features/exam/highlights";
import { buildExamHeatmapCells } from "@/features/exam/overview";
import {
  autoGradeQuestion,
  computeWeightedProgress,
  formatScoreNumber,
  questionMaxScore,
  scaleScore,
  summarizeAttemptScores,
  totalRawScore,
} from "@/features/exam/scoring";
import {
  DEFAULT_EXAM_SETTINGS,
  DEFAULT_EXAM_TIME_WEIGHTS,
  DEFAULT_EXAM_TYPE_SCORES,
  parseDurationMinutesInput,
  parseTargetMaxScoreInput,
  sanitizeExamSettings,
} from "@/features/exam/settings";
import {
  applyManualGrade,
  archiveExamRecord,
  createEmptyExamStoredState,
  createExamAttempt,
  deleteExamRecord,
  normalizeExamState,
  pruneExamState,
  submitExamAttempt,
  toggleQuestionMark,
} from "@/features/exam/state";
import { toStoredStateLike } from "@/features/quiz/runtime";
import { computeBankProgressPercent } from "@/source/bankExportMeta";
import {
  DEVICE_LOCAL_BANK_FIELDS,
  POLICY_COVERAGE,
  stripDeviceLocal,
  SYNCED_BANK_FIELDS,
} from "@/features/sync/model/policy";
import { QuestionCopyPattern } from "@/quiz/types/types";
import { subjectiveLogic } from "@/quiz/types/subjective/logic";
import { createEmptyStoredState, isUntouchedStoredState } from "@/store";
import type { ExamQuestion, ExamStoredState } from "@/types";

const SAMPLE_QUESTIONS: ExamQuestion[] = [
  { id: "j1", type: "judgment", question: "1 + 1 = 2", answer: true },
  {
    id: "s1",
    type: "single",
    question: "选 B",
    options: [{ text: "A" }, { text: "B" }],
    answer: [1],
  },
  {
    id: "m1",
    type: "multiple",
    question: "选 A 与 C",
    options: [{ text: "A" }, { text: "B" }, { text: "C" }],
    answer: [0, 2],
    score: 5,
  },
  {
    id: "b1",
    type: "blank",
    question: "首都是___",
    answer: "北京",
    score: 4,
  },
  {
    id: "sub1",
    type: "subjective",
    question: "简述 HTTP 与 HTTPS 的区别",
    answer: "HTTPS 增加 TLS 加密层",
    score: 25,
  },
  {
    id: "s_no_ans",
    type: "single",
    question: "无标准答案的选择题",
    options: [{ text: "X" }, { text: "Y" }],
    score: 3,
  },
];

describe("exam validation & bankFile parsing", () => {
  it("accepts all 5 exam types, optional answer, and optional positive score, whitelisting fields", () => {
    const withExtra = SAMPLE_QUESTIONS.map((q) => ({
      ...q,
      extraUnknownField: "should-be-stripped",
    }));
    const res = validateExamQuestions(withExtra);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.questions).toHaveLength(SAMPLE_QUESTIONS.length);
    for (const q of res.questions) {
      expect("extraUnknownField" in q).toBe(false);
    }
  });

  it("rejects non-positive score and invalid options when answer is omitted", () => {
    const badScore = validateExamQuestions([
      { id: "q1", type: "judgment", question: "x", score: 0 },
    ]);
    expect(badScore.ok).toBe(false);

    const badOpts = validateExamQuestions([
      { id: "q2", type: "single", question: "x", options: [{ text: "only" }] },
    ]);
    expect(badOpts.ok).toBe(false);
  });

  it("rejects memory type in exam mode", () => {
    const res = validateExamQuestions([
      { id: "m1", type: "memory", question: "q", answer: "a" },
    ]);
    expect(res.ok).toBe(false);
  });

  it("parses bank file with mode: 'exam'", () => {
    const raw = JSON.stringify({
      mode: "exam",
      title: "期中模拟卷",
      questions: SAMPLE_QUESTIONS,
    });
    const parsed = parseBankFileJson(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.mode).toBe("exam");
    expect(parsed.title).toBe("期中模拟卷");
    expect(parsed.questions).toHaveLength(SAMPLE_QUESTIONS.length);
  });
});

describe("exam settings & scoring", () => {
  it("sanitizes exam config cleanly and parses form inputs", () => {
    expect(sanitizeExamSettings(undefined)).toEqual(DEFAULT_EXAM_SETTINGS);
    expect(
      sanitizeExamSettings({ durationMinutes: 90.4, targetMaxScore: 100 }),
    ).toEqual({
      durationMinutes: 90,
      targetMaxScore: 100,
    });
    expect(
      sanitizeExamSettings({ durationMinutes: -5, targetMaxScore: 0 }),
    ).toEqual(DEFAULT_EXAM_SETTINGS);

    expect(parseDurationMinutesInput("60")).toBe(60);
    expect(parseDurationMinutesInput(" 45.6 ")).toBe(46);
    expect(parseDurationMinutesInput("")).toBeNull();
    expect(parseDurationMinutesInput("   ")).toBeNull();
    expect(parseDurationMinutesInput("0")).toBeNull();
    expect(parseDurationMinutesInput("-10")).toBeNull();
    expect(parseDurationMinutesInput("abc")).toBeNull();

    expect(parseTargetMaxScoreInput("100")).toBe(100);
    expect(parseTargetMaxScoreInput(" 75.56 ")).toBe(75.6);
    expect(parseTargetMaxScoreInput("")).toBeNull();
    expect(parseTargetMaxScoreInput("0")).toBeNull();
    expect(parseTargetMaxScoreInput("-5")).toBeNull();
    expect(parseTargetMaxScoreInput("NaN")).toBeNull();
  });

  it("computes max score using explicit score or type default", () => {
    expect(questionMaxScore(SAMPLE_QUESTIONS[0])).toBe(
      DEFAULT_EXAM_TYPE_SCORES.judgment,
    );
    expect(questionMaxScore(SAMPLE_QUESTIONS[1])).toBe(
      DEFAULT_EXAM_TYPE_SCORES.single,
    );
    expect(questionMaxScore(SAMPLE_QUESTIONS[2])).toBe(5);
    expect(totalRawScore(SAMPLE_QUESTIONS)).toBe(1 + 2 + 5 + 4 + 25 + 3);
  });

  it("scales 89 (+25) out of 120 to 74.2 (+20.8) out of 100", () => {
    const questions: ExamQuestion[] = [
      {
        id: "o1",
        type: "single",
        question: "q1",
        options: [{ text: "A" }, { text: "B" }],
        answer: [0],
        score: 95,
      },
      { id: "sub", type: "subjective", question: "q2", score: 25 },
    ];
    const grades = {
      o1: {
        status: "correct" as const,
        score: 89,
        maxScore: 95,
        source: "auto" as const,
      },
      sub: {
        status: "pending" as const,
        score: 0,
        maxScore: 25,
        source: "manual" as const,
      },
    };
    const summary = summarizeAttemptScores(questions, grades, 100);
    expect(summary.rawTotal).toBe(120);
    expect(summary.rawAwarded).toBe(89);
    expect(summary.rawPending).toBe(25);
    expect(summary.hasScaling).toBe(true);
    expect(summary.hasPending).toBe(true);
    expect(summary.scaledAwarded).toBe(74.2);
    expect(summary.scaledPending).toBe(20.8);
    expect(summary.scaledTotal).toBe(100);
    expect(formatScoreNumber(74.2)).toBe("74.2");
    expect(formatScoreNumber(100)).toBe("100");
    expect(scaleScore(25, 120, null)).toBe(25);
  });

  it("auto-grades objective questions and marks subjective/missing-answer as pending", () => {
    expect(autoGradeQuestion(SAMPLE_QUESTIONS[0], true)).toMatchObject({
      status: "correct",
      awardedScore: 1,
      isAuto: true,
    });
    expect(autoGradeQuestion(SAMPLE_QUESTIONS[0], false)).toMatchObject({
      status: "wrong",
      awardedScore: 0,
      isAuto: true,
    });
    expect(autoGradeQuestion(SAMPLE_QUESTIONS[1], [1])).toMatchObject({
      status: "correct",
      awardedScore: 2,
      isAuto: true,
    });
    expect(autoGradeQuestion(SAMPLE_QUESTIONS[2], [0, 2])).toMatchObject({
      status: "correct",
      awardedScore: 5,
      isAuto: true,
    });
    expect(autoGradeQuestion(SAMPLE_QUESTIONS[3], "北京")).toMatchObject({
      status: "correct",
      awardedScore: 4,
      isAuto: true,
    });
    expect(autoGradeQuestion(SAMPLE_QUESTIONS[4], "答案")).toMatchObject({
      status: "pending",
      awardedScore: 0,
      isAuto: false,
    });
    expect(autoGradeQuestion(SAMPLE_QUESTIONS[5], [0])).toMatchObject({
      status: "pending",
      awardedScore: 0,
      isAuto: false,
    });
  });

  it("computes weighted progress ratios using DEFAULT_EXAM_TIME_WEIGHTS", () => {
    expect(DEFAULT_EXAM_TIME_WEIGHTS).toEqual({
      single: 1,
      multiple: 1,
      judgment: 1,
      blank: 2,
      subjective: 20,
    });
    const questions: ExamQuestion[] = [
      {
        id: "q1",
        type: "single",
        question: "q1",
        options: [{ text: "A" }, { text: "B" }],
      },
      { id: "q2", type: "blank", question: "q2" },
      { id: "q3", type: "subjective", question: "q3" },
    ];
    // total weight = 1 + 2 + 20 = 23; answered = blank(2) + single(1) = 3
    const progress = computeWeightedProgress(
      questions,
      { q1: [0], q2: "ok" },
      30 * 60_000,
      60,
      ["q3"],
    );
    expect(progress.answeredCount).toBe(2);
    expect(progress.totalCount).toBe(3);
    expect(progress.remainingCount).toBe(1);
    expect(progress.markedCount).toBe(1);
    expect(progress.actualWeightRatio).toBeCloseTo(3 / 23, 5);
    expect(progress.expectedWeightRatio).toBeCloseTo(0.5, 5);
    expect(progress.expectedQuestionEquiv).toBe(1.5);
  });
});

describe("exam highlights, lifecycle & heatmap", () => {
  it("adds, toggles, filters, and removes highlights", () => {
    let list = addHighlight([], {
      id: "h1",
      target: "stem",
      start: 2,
      end: 6,
      text: "HTTP",
    });
    expect(list).toHaveLength(1);
    // duplicate range ignored
    list = addHighlight(list, {
      id: "h2",
      target: "stem",
      start: 2,
      end: 6,
      text: "HTTP",
    });
    expect(list).toHaveLength(1);
    list = addHighlight(list, {
      id: "h3",
      target: "option:0",
      start: 0,
      end: 1,
      text: "A",
    });
    expect(getHighlightsForTarget(list, "stem")).toHaveLength(1);
    list = toggleHighlight(list, {
      target: "stem",
      start: 2,
      end: 6,
      text: "HTTP",
    });
    expect(list).toHaveLength(1);
    list = removeHighlight(list, "h3");
    expect(list).toHaveLength(0);
  });

  it("handles highlight boundary cases: reversed range, negative offset, empty range, empty target, sorting", () => {
    // 反向选区应自动归一化为 [2, 6]
    let list = addHighlight([], {
      id: "rev",
      target: "stem",
      start: 6,
      end: 2,
      text: "HTTP",
    });
    expect(list).toEqual([
      { id: "rev", target: "stem", start: 2, end: 6, text: "HTTP" },
    ]);

    // 负数偏移、空区间、非整数、空 target 一律忽略
    list = addHighlight(list, {
      id: "neg",
      target: "stem",
      start: -2,
      end: 3,
      text: "x",
    });
    list = addHighlight(list, {
      id: "empty",
      target: "stem",
      start: 4,
      end: 4,
      text: "",
    });
    list = addHighlight(list, {
      id: "float",
      target: "stem",
      start: 1.5,
      end: 3,
      text: "x",
    });
    list = addHighlight(list, {
      id: "no-target",
      target: "" as "stem",
      start: 0,
      end: 2,
      text: "x",
    });
    expect(list).toHaveLength(1);

    // 排序：同 target 按 start 升序、再按 end 升序
    list = addHighlight(list, {
      id: "early",
      target: "stem",
      start: 0,
      end: 2,
      text: "ab",
    });
    list = addHighlight(list, {
      id: "same-start-shorter",
      target: "stem",
      start: 2,
      end: 4,
      text: "HT",
    });
    expect(getHighlightsForTarget(list, "stem").map((h) => h.id)).toEqual([
      "early",
      "same-start-shorter",
      "rev",
    ]);
  });

  it("handles full attempt lifecycle: start → mark → submit → archive → manual grade → delete", () => {
    let attempt = createExamAttempt({
      questions: SAMPLE_QUESTIONS,
      config: { durationMinutes: 60, targetMaxScore: 100 },
      now: 1000,
      id: "att_1",
    });
    attempt = {
      ...attempt,
      answers: { j1: true, s1: [1], m1: [0], b1: "北京", sub1: "TLS" },
      markedIds: toggleQuestionMark([], "m1"),
    };
    expect(attempt.markedIds).toEqual(["m1"]);

    let record = submitExamAttempt(attempt, SAMPLE_QUESTIONS, 5000);
    expect(record.submittedAt).toBe(5000);
    expect(record.finishedAt).toBe(5000);
    expect(record.grades.j1.status).toBe("correct");
    expect(record.grades.m1.status).toBe("wrong");
    expect(record.grades.sub1.status).toBe("pending");
    expect(record.grades.s_no_ans.status).toBe("pending");

    record = applyManualGrade(record, SAMPLE_QUESTIONS[4], 20);
    expect(record.grades.sub1).toEqual({
      status: "partial",
      score: 20,
      maxScore: 25,
      source: "manual",
    });

    let examState: ExamStoredState = {
      ...createEmptyExamStoredState(),
      activeAttempt: attempt,
    };
    examState = archiveExamRecord(examState, record);
    expect(examState.activeAttempt).toBeUndefined();
    expect(examState.records).toHaveLength(1);
    expect(examState.records[0].finishedAt).toBe(5000);

    examState = deleteExamRecord(examState, "att_1");
    expect(examState.records).toHaveLength(0);
  });

  it("rejects mixed-type arrays and invalid highlights during normalizeExamState", () => {
    const normalized = normalizeExamState({
      activeAttempt: {
        id: "att_mix",
        startedAt: 100,
        config: { durationMinutes: 30, targetMaxScore: null },
        answers: {
          pureNum: [0, 2],
          pureStr: ["a", "b"],
          mixed: [0, "a"],
          nonFinite: [0, Number.NaN],
          inf: [Number.POSITIVE_INFINITY],
        },
        markedIds: [],
        highlights: {
          j1: [
            { id: "ok", target: "stem", start: 0, end: 2, text: "ok" },
            { id: "ok2", target: "option:0", start: 1, end: 3, text: "ok" },
            { id: "badTarget", target: "other", start: 0, end: 2, text: "x" },
            { id: "negStart", target: "stem", start: -1, end: 2, text: "x" },
            { id: "floatEnd", target: "stem", start: 0, end: 2.5, text: "x" },
          ],
        },
        currentId: "j1",
        timeUpPrompted: false,
        elapsedMs: 0,
      },
      records: [],
      defaultConfig: { durationMinutes: 30, targetMaxScore: null },
    });

    expect(normalized?.activeAttempt?.answers).toEqual({
      pureNum: [0, 2],
      pureStr: ["a", "b"],
    });
    expect(normalized?.activeAttempt?.highlights.j1?.map((h) => h.id)).toEqual([
      "ok",
      "ok2",
    ]);
  });

  it("normalizes and prunes orphaned question references", () => {
    const raw = {
      activeAttempt: {
        id: "att_2",
        startedAt: 100,
        config: { durationMinutes: 30, targetMaxScore: null },
        answers: { j1: true, removed: true },
        markedIds: ["j1", "removed"],
        highlights: {
          j1: [{ id: "h", target: "stem", start: 0, end: 1, text: "1" }],
          removed: [{ id: "h2", target: "stem", start: 0, end: 1, text: "x" }],
        },
        currentId: "removed",
        timeUpPrompted: false,
        elapsedMs: 1200,
      },
      records: [
        {
          id: "rec_2",
          startedAt: 50,
          submittedAt: 90,
          finishedAt: 90,
          config: { durationMinutes: 30, targetMaxScore: null },
          answers: { j1: true, removed: true },
          markedIds: ["j1", "removed"],
          highlights: {
            j1: [{ id: "h", target: "stem", start: 0, end: 1, text: "1" }],
            removed: [
              { id: "h2", target: "stem", start: 0, end: 1, text: "x" },
            ],
          },
          grades: {
            j1: { status: "correct", score: 1, maxScore: 1, source: "auto" },
            removed: { status: "wrong", score: 0, maxScore: 1, source: "auto" },
          },
          elapsedMs: 500,
        },
      ],
      defaultConfig: { durationMinutes: 30, targetMaxScore: null },
    };
    const normalized = normalizeExamState(raw);
    expect(normalized?.activeAttempt?.id).toBe("att_2");
    const pruned = pruneExamState(normalized, new Set(["j1"]));
    expect(pruned?.activeAttempt?.answers).toEqual({ j1: true });
    expect(pruned?.activeAttempt?.markedIds).toEqual(["j1"]);
    expect(pruned?.activeAttempt?.currentId).toBeNull();
    expect(Object.keys(pruned?.activeAttempt?.highlights ?? {})).toEqual([
      "j1",
    ]);
    expect(Object.keys(pruned?.records[0]?.grades ?? {})).toEqual(["j1"]);
  });

  it("builds heatmap cells with distinct states for answered / marked / unanswered", () => {
    const cells = buildExamHeatmapCells(
      SAMPLE_QUESTIONS.slice(0, 4),
      { j1: true, s1: [1] },
      ["s1", "m1"],
      "j1",
    );
    expect(cells[0].status).toContain("已作答");
    expect(cells[0].mark).toEqual({ kind: "dot", ink: { tone: "cutout" } });
    expect(cells[1].status).toContain("已作答 · 已标记");
    expect(cells[2].status).toContain("未作答 · 已标记");
    expect(cells[3].status).toContain("未作答");
    expect(cells[3].paint).toBeUndefined();
  });

  it("registers exam fields in sync policy (syncs durable records/config, keeps activeAttempt device-local)", () => {
    expect(POLICY_COVERAGE.topLevel).toBe(true);
    expect(POLICY_COVERAGE.exam).toBe(true);
    expect(SYNCED_BANK_FIELDS).toContain("exam.records");
    expect(SYNCED_BANK_FIELDS).toContain("exam.defaultConfig");
    expect(SYNCED_BANK_FIELDS).toContain("exam.autoNextOnSelection");
    expect(DEVICE_LOCAL_BANK_FIELDS).toContain("exam.activeAttempt");

    const state = createEmptyStoredState();
    expect(isUntouchedStoredState(state)).toBe(true);
    const exam = {
      ...createEmptyExamStoredState(),
      activeAttempt: createExamAttempt({
        questions: SAMPLE_QUESTIONS,
        config: DEFAULT_EXAM_SETTINGS,
        id: "att_sync",
      }),
    };
    const withExam = { ...state, exam };
    expect(isUntouchedStoredState(withExam)).toBe(false);
    const stripped = stripDeviceLocal(withExam);
    expect(stripped?.exam).toEqual({
      records: exam.records,
      defaultConfig: exam.defaultConfig,
    });
    const withAutoNext = {
      ...state,
      exam: { ...createEmptyExamStoredState(), autoNextOnSelection: true },
    };
    expect(isUntouchedStoredState(withAutoNext)).toBe(false);

    const runtimeLike = {
      ...withAutoNext,
      masteredMistakes: {},
      pendingIds: [],
    };
    expect(toStoredStateLike(runtimeLike).exam).toEqual(withAutoNext.exam);

    const percent = computeBankProgressPercent(
      "exam",
      SAMPLE_QUESTIONS.slice(0, 4),
      {
        ...state,
        exam: {
          ...createEmptyExamStoredState(),
          activeAttempt: {
            ...createExamAttempt({
              questions: SAMPLE_QUESTIONS.slice(0, 4),
              config: DEFAULT_EXAM_SETTINGS,
              id: "att_pct",
            }),
            answers: {
              j1: true,
              s1: [], // 未作答，不应计入
              b1: "   ", // 空白字符串，不应计入
            },
          },
        },
      },
    );
    expect(percent).toBe(25);
  });

  it("drops activeAttempt during normalize/prune if an archived record with the same id already exists", () => {
    const attempt = createExamAttempt({
      questions: SAMPLE_QUESTIONS,
      config: DEFAULT_EXAM_SETTINGS,
      now: 1000,
      id: "att_dup",
    });
    const archived = submitExamAttempt(attempt, SAMPLE_QUESTIONS, 2000);
    const normalized = normalizeExamState({
      activeAttempt: attempt,
      records: [archived],
      defaultConfig: DEFAULT_EXAM_SETTINGS,
    });
    expect(normalized?.activeAttempt).toBeUndefined();
    expect(normalized?.records).toHaveLength(1);

    const pruned = pruneExamState(
      {
        activeAttempt: attempt,
        records: [archived],
        defaultConfig: DEFAULT_EXAM_SETTINGS,
      },
      new Set(SAMPLE_QUESTIONS.map((q) => q.id)),
    );
    expect(pruned?.activeAttempt).toBeUndefined();
    expect(pruned?.records).toHaveLength(1);
  });
});

describe("question copy text without answer", () => {
  const noAnswerQuestion: ExamQuestion = {
    id: "s_no_ans",
    type: "single",
    question: "无答案选择题",
    options: [{ text: "甲" }, { text: "乙" }],
    score: 5,
  };

  it("omits answer line in formatExamQuestionCopyText when question.answer is undefined", () => {
    expect(
      formatExamQuestionCopyText(
        noAnswerQuestion,
        undefined,
        QuestionCopyPattern.QuestionWithAnswer,
      ),
    ).toBe(["单选题：", "无答案选择题", "A. 甲", "B. 乙"].join("\n"));

    expect(
      formatExamQuestionCopyText(
        noAnswerQuestion,
        [0],
        QuestionCopyPattern.QuestionWithMyAnswerAndAnswer,
      ),
    ).toBe(
      ["单选题：", "无答案选择题", "A. 甲", "B. 乙", "", "我的答案：A"].join(
        "\n",
      ),
    );
  });

  it("omits answer line in subjectiveLogic.formatCopyText when answer is omitted", () => {
    const subjective: ExamQuestion = {
      id: "sub_empty",
      type: "subjective",
      question: "简述要点",
      score: 10,
    };
    const ctx = {
      selectedAnswers: [],
      blankAnswerInputs: ["我的作答内容"],
      shuffledOptions: [],
    };
    expect(
      subjectiveLogic.formatCopyText(
        subjective as Parameters<typeof subjectiveLogic.formatCopyText>[0],
        ctx,
        QuestionCopyPattern.QuestionWithAnswer,
      ),
    ).toBe(["主观题：", "简述要点"].join("\n"));
    expect(
      subjectiveLogic.formatCopyText(
        subjective as Parameters<typeof subjectiveLogic.formatCopyText>[0],
        ctx,
        QuestionCopyPattern.QuestionWithMyAnswerAndAnswer,
      ),
    ).toBe(["主观题：", "简述要点", "", "我的答案：我的作答内容"].join("\n"));
  });
});

describe("buildExamMarkdown 题数统计零项隐藏", () => {
  it("omits zero-count breakdown clauses and avoids dangling separators", () => {
    const questions = SAMPLE_QUESTIONS.slice(0, 2); // j1, s1
    let attempt = createExamAttempt({
      questions,
      config: DEFAULT_EXAM_SETTINGS,
      now: 1000,
      id: "att_md",
    });
    attempt = { ...attempt, answers: { j1: true, s1: [1] } };
    const record = submitExamAttempt(attempt, questions, 2000);
    const summary = summarizeAttemptScores(questions, record.grades, null);

    const md = buildExamMarkdown({
      title: "测验",
      questions,
      attempt: record,
      summary,
    });
    expect(md).toContain("- **题数统计**：正确 2 · 共 2 题");
    expect(md).not.toContain("错误 0");
    expect(md).not.toContain("部分得分 0");
    expect(md).not.toContain("待批改 0");
  });

  it("includes only non-zero statuses in order with total", () => {
    const questions = [SAMPLE_QUESTIONS[0], SAMPLE_QUESTIONS[4]]; // j1 + subjective
    const attempt = createExamAttempt({
      questions,
      config: DEFAULT_EXAM_SETTINGS,
      now: 1000,
      id: "att_md_partial",
    });
    let record = submitExamAttempt(attempt, questions, 2000);
    record = applyManualGrade(record, questions[1], 10); // partial
    const summary = summarizeAttemptScores(questions, record.grades, null);

    const md = buildExamMarkdown({
      title: "测验",
      questions,
      attempt: record,
      summary,
    });
    expect(md).toContain("- **题数统计**：错误 1 · 部分得分 1 · 共 2 题");
    expect(md).not.toContain("正确 0");
    expect(md).not.toContain("待批改 0");
  });
});
