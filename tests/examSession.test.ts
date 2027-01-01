import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_PREFIX_STATE } from "@/config";
import {
  EXAM_AUTO_NEXT_DELAY_MS,
  ExamSession,
} from "@/features/exam/ExamSession.svelte";
import { createExamAttempt } from "@/features/exam/state";
import { syncEngine } from "@/features/sync/engine.svelte";
import { notifyStorageWrite } from "@/lib/storageBus";
import { appSound } from "@/sound";
import { createEmptyStoredState, loadStoredState, saveState } from "@/store";
import type { ExamQuestion } from "@/types";

const BANK_ID = "exam_session_test_bank";

const QUESTIONS: ExamQuestion[] = [
  { id: "q1", type: "judgment", question: "1 + 1 = 2", answer: true, score: 2 },
  {
    id: "q2",
    type: "single",
    question: "选 B",
    options: [{ text: "A" }, { text: "B" }],
    answer: [1],
    score: 3,
  },
  {
    id: "q3",
    type: "subjective",
    question: "简答题",
    score: 10,
  },
];

describe("ExamSession", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-19T10:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does not start timer in constructor, ticks elapsedMs without cloning examState, and syncs on pauseTimer", () => {
    const existingAttempt = createExamAttempt({
      questions: QUESTIONS,
      config: { durationMinutes: 30, targetMaxScore: null },
      now: Date.now() - 5000,
      id: "att_existing",
    });
    existingAttempt.elapsedMs = 5000;
    saveState(BANK_ID, {
      ...createEmptyStoredState(),
      exam: {
        activeAttempt: existingAttempt,
        records: [],
        defaultConfig: { durationMinutes: 30, targetMaxScore: null },
      },
    });

    const session = new ExamSession(BANK_ID, QUESTIONS);
    expect(session.elapsedMs).toBe(5000);

    // 构造后不自动启动计时器
    vi.advanceTimersByTime(3000);
    expect(session.elapsedMs).toBe(5000);

    // 显式恢复计时器：每秒只更新 elapsedMs，不克隆 examState
    session.resumeTimer();
    const examStateRefBefore = session.examState;
    vi.advanceTimersByTime(3000);
    expect(session.elapsedMs).toBe(8000);
    expect(session.examState).toBe(examStateRefBefore);

    // pauseTimer 同步 elapsedMs 到 activeAttempt 并持久化
    session.pauseTimer();
    expect(session.activeAttempt?.elapsedMs).toBe(8000);
    expect(loadStoredState(BANK_ID).exam?.activeAttempt?.elapsedMs).toBe(8000);

    // 暂停后不再推进
    vi.advanceTimersByTime(2000);
    expect(session.elapsedMs).toBe(8000);

    session.destroy();
  });

  it("detects timeUp using activeAttempt.timeUpPrompted as single source of truth", () => {
    const session = new ExamSession(BANK_ID, QUESTIONS);
    session.startExam({ durationMinutes: 1, targetMaxScore: null });
    expect(session.isTimeUp).toBe(false);

    vi.advanceTimersByTime(60_000);
    expect(session.remainingMs).toBe(0);
    expect(session.isTimeUp).toBe(true);

    session.dismissTimeUp();
    expect(session.activeAttempt?.timeUpPrompted).toBe(true);
    expect(session.isTimeUp).toBe(false);
    expect(loadStoredState(BANK_ID).exam?.activeAttempt?.timeUpPrompted).toBe(
      true,
    );

    session.destroy();
  });

  it("manages scheduleAutoNext and cancels it on navigation, submit, reload, and destroy", () => {
    const session = new ExamSession(BANK_ID, QUESTIONS);
    session.setAutoNextOnSelection(true);
    session.startExam();
    expect(session.currentQuestion?.id).toBe("q1");

    // 正常触发自动跳题
    session.scheduleAutoNext("q1", EXAM_AUTO_NEXT_DELAY_MS);
    vi.advanceTimersByTime(EXAM_AUTO_NEXT_DELAY_MS);
    expect(session.currentQuestion?.id).toBe("q2");

    // 手动切题取消挂起的定时器
    session.scheduleAutoNext("q2", 500);
    session.goToQuestion("q1");
    vi.advanceTimersByTime(600);
    expect(session.currentQuestion?.id).toBe("q1");

    // 关闭开关取消挂起的定时器
    session.scheduleAutoNext("q1", 500);
    session.setAutoNextOnSelection(false);
    vi.advanceTimersByTime(600);
    expect(session.currentQuestion?.id).toBe("q1");

    // reloadFromStorage 重置 lastSubmittedRecordId 并取消定时器
    session.setAutoNextOnSelection(true);
    session.scheduleAutoNext("q1", 500);
    session.lastSubmittedRecordId = "fake_rec";
    notifyStorageWrite(STORAGE_PREFIX_STATE + BANK_ID);
    expect(session.lastSubmittedRecordId).toBeNull();
    vi.advanceTimersByTime(600);
    expect(session.currentQuestion?.id).toBe("q1");

    session.destroy();
  });

  it("flushes sync on both gradeQuestion and applyGradesBatch, and plays sound on deleteRecord", () => {
    const flushSpy = vi.spyOn(syncEngine, "flush").mockResolvedValue(undefined);
    const soundSpy = vi.spyOn(appSound, "play").mockImplementation(() => {});

    const session = new ExamSession(BANK_ID, QUESTIONS);
    session.startExam();
    session.setAnswer("q1", true);
    session.setAnswer("q3", "主观题作答");
    const recordId = session.submit();
    expect(recordId).not.toBeNull();
    expect(session.activeAttempt).toBeUndefined();
    expect(session.lastSubmittedRecordId).toBe(recordId);

    flushSpy.mockClear();
    session.gradeQuestion("q3", 8, recordId!);
    expect(session.records[0].grades.q3).toEqual({
      status: "partial",
      score: 8,
      maxScore: 10,
      source: "manual",
    });
    expect(flushSpy).toHaveBeenCalledTimes(1);

    flushSpy.mockClear();
    const updated = session.applyGradesBatch({ q3: 10 }, recordId!);
    expect(updated).toBe(1);
    expect(session.records[0].grades.q3.status).toBe("correct");
    expect(flushSpy).toHaveBeenCalledTimes(1);

    // 不存在的 recordId 不播放音效、不 flush
    flushSpy.mockClear();
    soundSpy.mockClear();
    session.deleteRecord("non_existent");
    expect(soundSpy).not.toHaveBeenCalled();
    expect(flushSpy).not.toHaveBeenCalled();

    // 删除记录播放 progress-reset 并 flush
    session.deleteRecord(recordId!);
    expect(session.records).toHaveLength(0);
    expect(soundSpy).toHaveBeenCalledWith("progress-reset");
    expect(flushSpy).toHaveBeenCalledTimes(1);

    session.destroy();
  });

  it("links highlights with question marks and avoids redundant persist in updateQuestions", () => {
    const session = new ExamSession(BANK_ID, QUESTIONS);
    session.startExam();

    session.addHighlight("q1", {
      id: "h1",
      target: "stem",
      start: 0,
      end: 3,
      text: "1 +",
    });
    expect(session.activeAttempt?.markedIds).toContain("q1");
    expect(session.activeAttempt?.highlights.q1).toHaveLength(1);

    // 移除最后一条划重点同步取消标记
    session.removeHighlight("q1", "h1");
    expect(session.activeAttempt?.markedIds).not.toContain("q1");
    expect(session.activeAttempt?.highlights.q1).toBeUndefined();

    // toggleHighlight 添加后再取消标记应清除划重点
    session.toggleHighlight("q1", {
      id: "h2",
      target: "stem",
      start: 0,
      end: 3,
      text: "1 +",
    });
    expect(session.activeAttempt?.markedIds).toContain("q1");
    session.toggleMark("q1");
    expect(session.activeAttempt?.markedIds).not.toContain("q1");
    expect(session.activeAttempt?.highlights.q1).toBeUndefined();

    // updateQuestions：未触发任何裁剪时不写盘
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    session.updateQuestions([
      ...QUESTIONS,
      { id: "q4", type: "judgment", question: "新增题", answer: false },
    ]);
    expect(setItemSpy).not.toHaveBeenCalled();

    // updateQuestions：删除当前题目触发裁剪时才写盘
    session.updateQuestions(QUESTIONS.slice(1));
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(session.activeAttempt?.currentId).toBe("q2");

    session.destroy();
  });
});
