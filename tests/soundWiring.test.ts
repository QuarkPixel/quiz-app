import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appSound } from "@/sound";
import { QuizSession } from "@/quiz/session/QuizSession.svelte";
import { MemorySession } from "@/features/memory/MemorySession.svelte";
import { createReviewProgress } from "@/features/memory/algorithm";
import { dueAnchor } from "@/features/memory/day";
import { createDefaultMemorySettings } from "@/features/memory/settings";
import {
  createDefaultSettings,
  createDefaultUiPreferences,
  saveState,
} from "@/store";
import { globalSettingsStore } from "@/features/globalSettings.svelte";
import type { MemoryBank, QuizBank } from "@/source/types";

/**
 * 「业务事件 → 语义音效」的接线测试。
 *
 * 声音本身（开关、手势、音量、播放器生命周期）由 `sound.test.ts` 守；
 * 这里只确认各条业务路径**在正确的时机**叫了 `appSound.play(正确的事件)`：
 * 判分在状态落定之后、标熟只在新掌握时、会话的开始 / 结束各一声。
 *
 * 用 spy 替换单例的 `play`，不会创建 AudioContext。
 */

const QUIZ_BANK: QuizBank = {
  id: "sound_wiring_quiz",
  name: "接线题库",
  mode: "quiz",
  questions: [{ id: "q1", type: "judgment", question: "判断题", answer: true }],
};

const MEMORY_BANK: MemoryBank = {
  id: "sound_wiring_memory",
  name: "接线记忆题库",
  mode: "memory",
  questions: [{ id: "m1", type: "memory", question: "题", answer: "答" }],
};

function quizSession(): QuizSession {
  const session = new QuizSession(QUIZ_BANK, {
    flash: () => {},
    toast: () => {},
  });
  session.initialize();
  return session;
}

/** 开一轮学习，屏上就是 m1 那张卡；开始音清掉，只留自评那一声。 */
function askingMemoryCard(): MemorySession {
  const session = new MemorySession(MEMORY_BANK, {
    flash: () => {},
    toast: () => {},
  });
  session.startLearning();
  play.mockClear();
  return session;
}

let play: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  localStorage.clear();
  globalSettingsStore.reload();
  play = vi.spyOn(appSound, "play").mockReturnValue(false);
});

afterEach(() => {
  play.mockRestore();
  localStorage.clear();
});

describe("刷题模式", () => {
  it("答对 / 答错分别响 answer-correct / answer-wrong", () => {
    const correct = quizSession();
    correct.selectedAnswers = [0];
    correct.submit();
    expect(play).toHaveBeenCalledWith("answer-correct");

    play.mockClear();
    // 上面那次 submit 会把「屏上会话」写进 localStorage；换一道错题前先清干净，
    // 否则新会话会恢复成判分后的状态，submit 直接空操作。
    localStorage.clear();
    globalSettingsStore.reload();
    const wrong = quizSession();
    wrong.selectedAnswers = [1];
    wrong.submit();
    expect(play).toHaveBeenCalledWith("answer-wrong");
  });

  it("视作正确按「答对」处理", () => {
    const session = quizSession();
    session.selectedAnswers = [1];
    session.submit();
    play.mockClear();

    session.treatLastAnswerAsCorrect();
    expect(play).toHaveBeenCalledWith("answer-correct");
  });

  it("跳过当前填空重写响 next-question，非重写态不响", () => {
    const blankBank: QuizBank = {
      id: "sound_wiring_blank_retry",
      name: "填空重写接线",
      mode: "quiz",
      questions: [
        { id: "b1", type: "blank", question: "一", answer: "one" },
        { id: "b2", type: "blank", question: "二", answer: "two" },
      ],
    };
    const session = new QuizSession(blankBank, {
      flash: () => {},
      toast: () => {},
    });
    session.appState.settings.retryBlankOnWrong = true;
    session.initialize();
    play.mockClear();

    // 非重写态调用不响
    session.skipBlankRetry();
    expect(play).not.toHaveBeenCalled();

    // 答错 → 进入重写 → 跳过重写
    session.blankAnswerInputs = ["wrong"];
    session.submit();
    session.advanceQuestionFlow();
    play.mockClear();

    session.skipBlankRetry();
    expect(play).toHaveBeenCalledWith("next-question");
  });

  it("标熟响 question-mastered；重复标同一道不再响", () => {
    const session = quizSession();
    session.markCurrentAsMastered();
    expect(play).toHaveBeenCalledWith("question-mastered");

    play.mockClear();
    session.markAsMastered("q1");
    expect(play).not.toHaveBeenCalledWith("question-mastered");
  });

  it("重置当前题库进度响 progress-reset", () => {
    const session = quizSession();
    session.reset();
    expect(play).toHaveBeenCalledWith("progress-reset");
  });

  it("活动池展开 / 收起分别响 drag-start / drop", () => {
    const session = quizSession();
    const initiallyOpen = session.appState.ui.showPool;

    session.togglePool();
    expect(play).toHaveBeenLastCalledWith(
      initiallyOpen ? "pool-collapse" : "pool-expand",
    );

    session.togglePool();
    expect(play).toHaveBeenLastCalledWith(
      initiallyOpen ? "pool-expand" : "pool-collapse",
    );
  });

  it("抽屉的 setPoolOpen 同状态不重复响，变状态才响", () => {
    const session = quizSession();
    const before = session.appState.ui.showPool;

    play.mockClear();
    session.setPoolOpen(before);
    expect(play, "同状态设定是幂等的，不该出声").not.toHaveBeenCalled();

    session.setPoolOpen(!before);
    expect(play).toHaveBeenLastCalledWith(
      before ? "pool-collapse" : "pool-expand",
    );
  });

  it("首次全部掌握进入完成页响 round-complete，重复进入不叠音，重置后再次掌握仍响", () => {
    const session = quizSession();
    expect(session.allMastered).toBe(false);

    play.mockClear();
    session.markCurrentAsMastered();
    expect(session.allMastered).toBe(true);
    expect(play).toHaveBeenCalledWith("round-complete");

    play.mockClear();
    session.selectNext();
    expect(play).not.toHaveBeenCalledWith("round-complete");

    session.reset();
    expect(session.allMastered).toBe(false);
    play.mockClear();

    session.markCurrentAsMastered();
    expect(session.allMastered).toBe(true);
    expect(play).toHaveBeenCalledWith("round-complete");
  });

  it("初始化已全部掌握的题库时不响 round-complete", () => {
    const first = quizSession();
    first.markCurrentAsMastered();
    expect(first.allMastered).toBe(true);

    play.mockClear();
    const reopened = quizSession();
    expect(reopened.allMastered).toBe(true);
    expect(play).not.toHaveBeenCalledWith("round-complete");
  });
});

describe("记忆模式", () => {
  it("进入学习 / 退出会话各一声", () => {
    const session = new MemorySession(MEMORY_BANK, {
      flash: () => {},
      toast: () => {},
    });

    session.startLearning();
    expect(session.run).toBe("learning");
    expect(play).toHaveBeenCalledWith("session-start");

    play.mockClear();
    session.exitSession();
    expect(session.run).toBe("idle");
    expect(play).toHaveBeenCalledWith("session-end");
  });

  it("没有可学的卡时不开轮，也不响", () => {
    const session = new MemorySession(
      { ...MEMORY_BANK, questions: [] },
      { flash: () => {}, toast: () => {} },
    );

    session.startLearning();
    expect(session.run).toBe("idle");
    expect(play).not.toHaveBeenCalledWith("session-start");
  });

  it("静默恢复学习 / 复习会话时不响 session-start", () => {
    const learnSession = new MemorySession(MEMORY_BANK, {
      flash: () => {},
      toast: () => {},
    });

    learnSession.startLearning({ silent: true });
    expect(learnSession.run).toBe("learning");
    expect(play).not.toHaveBeenCalledWith("session-start");

    localStorage.clear();
    saveState(MEMORY_BANK.id, {
      masteredIds: [],
      masteredMistakes: {},
      activePool: [],
      currentRound: 0,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
      memory: {
        progress: { m1: createReviewProgress(dueAnchor(20250101), 1) },
        settings: createDefaultMemorySettings(),
      },
    });
    const reviewSession = new MemorySession(MEMORY_BANK, {
      flash: () => {},
      toast: () => {},
    });
    play.mockClear();

    reviewSession.startReview({ silent: true });
    expect(reviewSession.run).toBe("reviewing");
    expect(play).not.toHaveBeenCalledWith("session-start");

    reviewSession.exitSession({ silent: true });
    expect(reviewSession.run).toBe("idle");
    expect(play).not.toHaveBeenCalledWith("session-end");
  });

  it("三档自评三种反馈：知道 / 模糊 / 忘记各有各的声音", () => {
    const know = askingMemoryCard();
    know.pick("know");
    expect(play).toHaveBeenLastCalledWith("answer-correct");

    localStorage.clear();
    globalSettingsStore.reload();
    const fuzzy = askingMemoryCard();
    fuzzy.pick("fuzzy");
    expect(
      play,
      "模糊单独一档，不能借答对 / 答错的声音",
    ).toHaveBeenLastCalledWith("memory-fuzzy");

    localStorage.clear();
    globalSettingsStore.reload();
    const forget = askingMemoryCard();
    forget.pick("forget");
    expect(play).toHaveBeenLastCalledWith("answer-wrong");
  });

  it("答案页改判三档各自播放对应反馈音", () => {
    const session = askingMemoryCard();
    session.pick("know");
    play.mockClear();

    session.changeAnswer("fuzzy");
    expect(play).toHaveBeenLastCalledWith("memory-fuzzy");

    session.changeAnswer("forget");
    expect(play).toHaveBeenLastCalledWith("answer-wrong");

    session.changeAnswer("know");
    expect(play).toHaveBeenLastCalledWith("answer-correct");
  });
});

describe("懒加载门面：首次开启音效试听", () => {
  afterEach(() => {
    vi.doUnmock("@/sound/service");
    vi.resetModules();
  });

  it("首次开启音效立即拉起引擎，加载完成后补播 sound-enabled 且不因未见手势被吞", async () => {
    play.mockRestore();
    vi.resetModules();

    const played: Array<{ event: string; options?: unknown }> = [];
    let gestureTriggered = false;

    vi.doMock("@/sound/service", () => ({
      createSoundService: vi.fn(() => ({
        attachUnlockGesture: vi.fn(
          (target?: { addEventListener: Function }) => {
            const onGesture = () => {
              gestureTriggered = true;
            };
            target?.addEventListener("pointerdown", onGesture, {
              capture: true,
              passive: true,
            });
            return () => {};
          },
        ),
        play: vi.fn((event: string, options?: unknown) => {
          if (!gestureTriggered) return false;
          played.push({ event, options });
          return true;
        }),
        applyPreferences: vi.fn(),
        dispose: vi.fn(async () => {}),
      })),
    }));

    const { appSound: freshAppSound, preloadSound } =
      await import("@/sound/app");

    freshAppSound.applyPreferences({ soundEnabled: true, soundVolume: 0.7 });
    // 同步返回 false，但已立即启动加载并登记最新待播 cue
    expect(freshAppSound.play("sound-enabled")).toBe(false);

    await preloadSound();
    expect(gestureTriggered).toBe(true);
    expect(played).toEqual([{ event: "sound-enabled", options: undefined }]);
  });

  it("加载完成前又关闭音效，不补播过期的 sound-enabled", async () => {
    play.mockRestore();
    vi.resetModules();

    const enginePlay = vi.fn(() => true);
    vi.doMock("@/sound/service", () => ({
      createSoundService: vi.fn(() => ({
        attachUnlockGesture: vi.fn(() => () => {}),
        play: enginePlay,
        applyPreferences: vi.fn(),
        dispose: vi.fn(async () => {}),
      })),
    }));

    const { appSound: freshAppSound, preloadSound } =
      await import("@/sound/app");

    freshAppSound.applyPreferences({ soundEnabled: true, soundVolume: 0.7 });
    freshAppSound.play("sound-enabled");
    freshAppSound.applyPreferences({ soundEnabled: false, soundVolume: 0.7 });

    await preloadSound();
    expect(enginePlay).not.toHaveBeenCalled();
  });

  it("加载期间连续触发多个 play，加载完后只补播最新一条", async () => {
    play.mockRestore();
    vi.resetModules();

    const enginePlay = vi.fn(() => true);
    vi.doMock("@/sound/service", () => ({
      createSoundService: vi.fn(() => ({
        attachUnlockGesture: vi.fn(() => () => {}),
        play: enginePlay,
        applyPreferences: vi.fn(),
        dispose: vi.fn(async () => {}),
      })),
    }));

    const { appSound: freshAppSound, preloadSound } =
      await import("@/sound/app");

    freshAppSound.applyPreferences({ soundEnabled: true, soundVolume: 0.7 });
    freshAppSound.play("sound-enabled");
    freshAppSound.play("volume-changed", {
      cooldownMs: 45,
      retrigger: "restart",
    });

    await preloadSound();
    expect(enginePlay).toHaveBeenCalledTimes(1);
    expect(enginePlay).toHaveBeenCalledWith("volume-changed", {
      cooldownMs: 45,
      retrigger: "restart",
    });
  });
});
