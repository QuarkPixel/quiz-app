// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  PROGRESS_ENVELOPE_KIND,
  PROGRESS_ENVELOPE_VERSION,
  exportProgress,
  importProgress,
  type ProgressEnvelopePayload,
} from "@/features/importExport";
import {
  COMPRESSED_ENVELOPE_VERSION,
  decodeEnvelope,
} from "@/lib/compressedEnvelope";
import { deflateRaw, toBase64url } from "@/lib/compression";
import { createDefaultMemorySettings } from "@/features/memory/settings";
import { createDefaultTtsSettings } from "@/tts/settings";
import {
  addDays,
  createLearningProgress,
  createReviewProgress,
} from "@/features/memory/algorithm";
import type { MemoryQuestion, MemoryStoredState, StoredState } from "@/types";

const HASH = "0123abcdef123456";
const BASE_TIME = new Date(2025, 2, 10, 8, 0, 0).getTime();

const QUESTIONS: MemoryQuestion[] = [
  { id: "m1", type: "memory", question: "取得进步", answer: "make progress" },
  { id: "m2", type: "memory", question: "1+1", answer: "2" },
  { id: "m3", type: "memory", question: "地球最大行星", answer: "错，是木星" },
  { id: "m4", type: "memory", question: "静夜思作者", answer: "李白" },
];

function baseState(memory?: MemoryStoredState): StoredState {
  return {
    masteredIds: [],
    masteredMistakes: {},
    activePool: [],
    currentRound: 3,
    filterType: "all",
    settings: {
      activePoolSize: 25,
      correctStreakToMaster: 3,
      correctStreakAfterMistake: 4,
      selectionMode: "random",
      notifyNewQuestionInPool: false,
      autoSubmitOnSelection: false,
      autoNextOnCorrect: false,
      retryBlankOnWrong: false,
      tts: createDefaultTtsSettings(),
    },
    ui: { progressFocused: true, showPool: false },
    memory,
  };
}

/**
 * 把手工构造的紧凑数组压成进度串（和导出同格式），用来测解码端的校验。
 * 必须 await 写流，否则损坏输入会产生未处理的 promise rejection。
 */
async function encodePayload(payload: unknown[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const stream = new Blob([bytes])
    .stream()
    .pipeThrough(new CompressionStream("deflate-raw"));
  const buffer = new Uint8Array(await new Response(stream).arrayBuffer());
  let binary = "";
  for (const byte of buffer) binary += String.fromCharCode(byte);
  return `${HASH}.${btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "")}`;
}

describe("记忆模式进度：导入导出往返", () => {
  it("导出再导入，进度与设置都还原", async () => {
    const memory: MemoryStoredState = {
      progress: {
        m1: { ...createReviewProgress(BASE_TIME), level: 3, lapses: 2 },
        m2: {
          ...createReviewProgress(BASE_TIME),
          nextDue: addDays(BASE_TIME, 63),
        },
        m3: createLearningProgress(2),
        m4: { state: "mastered", level: 0, streak: 0, nextDue: 0, lapses: 5 },
      },
      settings: {
        ...createDefaultMemorySettings(),
        graduateReviews: 5,
        targetRetention: 0.85,
      },
    };

    const encoded = await exportProgress(baseState(memory), HASH, QUESTIONS);
    const outer = JSON.parse(encoded) as { v?: unknown; d?: unknown };
    expect(outer.v).toBe(COMPRESSED_ENVELOPE_VERSION);
    expect(typeof outer.d).toBe("string");

    const decoded = await importProgress(encoded, HASH, QUESTIONS);

    expect(decoded.memory?.settings).toEqual(memory.settings);
    expect(decoded.memory?.progress).toEqual(memory.progress);
    // 记忆分支下刷题专属字段是空值
    expect(decoded.masteredIds).toEqual([]);
    expect(decoded.activePool).toEqual([]);
    expect(decoded.filterType).toBe("all");
    expect(decoded.ui.progressFocused).toBe(true);
    expect(decoded.currentRound).toBe(3);
  });

  it("新格式导出为版本化压缩信封并剥离 memory.sessions 与 rev；没有 memory 段的题库仍走刷题分支", async () => {
    const withMemory = await exportProgress(
      baseState({
        progress: {
          m1: { ...createLearningProgress(1), rev: 7 },
        },
        settings: createDefaultMemorySettings(),
        learnedDay: 20250310,
        sessions: {
          learning: {
            id: "learn-1",
            day: 20250310,
            round: {
              goal: 1,
              cardIds: ["m1"],
              masteredIds: [],
              answers: 0,
            },
            queue: ["m1"],
            currentId: "m1",
            answered: false,
            rev: 1,
          },
        },
      }),
      HASH,
      QUESTIONS,
    );
    const withoutMemory = await exportProgress(
      baseState(undefined),
      HASH,
      QUESTIONS,
    );

    const memPayload = JSON.parse(
      (await decodeEnvelope(withMemory))!,
    ) as ProgressEnvelopePayload & {
      state: { memory?: Record<string, unknown> };
    };
    expect(memPayload.kind).toBe(PROGRESS_ENVELOPE_KIND);
    expect(memPayload.version).toBe(PROGRESS_ENVELOPE_VERSION);
    expect(memPayload.mode).toBe("memory");
    expect(memPayload.state.memory?.sessions).toBeUndefined();
    expect(memPayload.state.memory?.learnedDay).toBe(20250310);
    expect(
      (
        memPayload.state.memory?.progress as Record<
          string,
          Record<string, unknown>
        >
      ).m1?.rev,
    ).toBeUndefined();

    const quizPayload = JSON.parse(
      (await decodeEnvelope(withoutMemory))!,
    ) as ProgressEnvelopePayload;
    expect(quizPayload.mode).toBe("quiz");

    // 完全没有 memory 段的（刷题模式）题库，解码后不应多出 memory 段
    const decoded = await importProgress(withoutMemory, HASH, QUESTIONS);
    expect(decoded.memory).toBeUndefined();
  });

  it("一道卡都没学过的记忆题库：仍走记忆分支，掌握阈值与每轮题数不丢", async () => {
    // 关键点：progress 是空的，但题库是记忆模式（有 memory 段）。
    // 早期实现按「progress 非空」判断，这里会掉进刷题分支，
    // 导入后 graduateLevel / roundTarget 静默回到默认值。
    const memory: MemoryStoredState = {
      progress: {},
      settings: {
        graduateReviews: 3,
        targetRetention: 0.88,
        roundTarget: 9,
        lockRoundPool: true,
      },
    };

    const encoded = await exportProgress(baseState(memory), HASH, QUESTIONS);
    const payload = JSON.parse(
      (await decodeEnvelope(encoded))!,
    ) as ProgressEnvelopePayload;

    expect(payload.mode).toBe("memory");
    if (payload.mode === "memory") {
      expect(payload.state.memory.settings).toEqual(memory.settings);
      expect(payload.state.memory.progress).toEqual({});
    }

    const decoded = await importProgress(encoded, HASH, QUESTIONS);
    expect(
      decoded.memory?.settings,
      "掌握阈值 / 每轮题数 / 每轮限定题数都要带回来",
    ).toEqual(memory.settings);
    expect(decoded.memory?.progress).toEqual({});
  });

  it("老备份（v9，设置数组只有 graduateLevel 与 roundTarget）：无损迁移到 graduateReviews 并默认关闭 lockRoundPool", async () => {
    // 手写一份「设置只有两项」的 v9 payload：解码不该报错，graduateLevel=6 自动迁为 3 次
    const legacy = await encodePayload([
      9,
      QUESTIONS.length,
      "",
      [],
      3,
      0,
      [25, 3, 4, "random", 0],
      [1, 0],
      "",
      [[[0, 1, 4, 0, addDays(BASE_TIME, 5), 1]], [6, 9], []],
    ]);
    const decoded = await importProgress(legacy, HASH, QUESTIONS);

    expect(decoded.memory?.settings.graduateReviews).toBe(3);
    expect(decoded.memory?.settings.targetRetention).toBe(0.9);
    expect(decoded.memory?.settings.roundTarget).toBe(9);
    expect(decoded.memory?.settings.lockRoundPool).toBe(false);
    expect(decoded.memory?.progress.m1).toMatchObject({
      state: "reviewing",
      level: 4,
      lapses: 1,
    });
  });

  it("不同题库 ID 前缀在题目结构匹配时仍可兼容导入；新格式遇到不存在的题目 id 会报错", async () => {
    const encoded = await exportProgress(
      baseState({
        progress: { m1: createLearningProgress(1) },
        settings: createDefaultMemorySettings(),
      }),
      HASH,
      QUESTIONS,
    );

    const restored = await importProgress(
      encoded,
      "otherhash0000000",
      QUESTIONS,
    );
    expect(restored.memory?.progress.m1?.streak).toBe(1);
    await expect(
      importProgress(encoded, HASH, QUESTIONS.slice(1)),
    ).rejects.toThrow(/题目 id 不存在/);
  });

  it("导入的进度里出现题库中不存在的题目索引时报错", async () => {
    // 手工造一个索引越界的 payload，确认解码端会拒绝
    const encoded = await encodePayload([
      9,
      QUESTIONS.length,
      "",
      [],
      0,
      0,
      [25, 3, 4, "random", 0],
      [0, 0],
      "",
      [[[999, 0, 0, 1, 0, 0]], [7, 5], []],
    ]);

    await expect(importProgress(encoded, HASH, QUESTIONS)).rejects.toThrow(
      /记忆模式题目索引错误/,
    );
  });

  it("到期时间戳超出 Date 上界时拒绝（1e30 是整数，但会让卡片永不到期）", async () => {
    const encoded = await encodePayload([
      9,
      QUESTIONS.length,
      "",
      [],
      0,
      0,
      [25, 3, 4, "random", 0],
      [0, 0],
      "",
      [[[0, 1, 2, 0, 1e30, 0]], [7, 5], []],
    ]);

    await expect(importProgress(encoded, HASH, QUESTIONS)).rejects.toThrow(
      /记忆模式到期时间格式错误/,
    );
  });
});

describe("记忆模式进度：导出失败路径", () => {
  it("进度里有题库不存在的 id 时导出抛错", async () => {
    const state = baseState({
      progress: { gone: createLearningProgress(1) },
      settings: createDefaultMemorySettings(),
    });
    await expect(exportProgress(state, HASH, QUESTIONS)).rejects.toThrow(
      /题库中不存在的题目 id/,
    );
  });
});

describe("记忆模式进度：导出不该被刷题字段拖累", () => {
  it("masteredIds 里带着题库中不存在的 id，记忆模式照样能导出", async () => {
    // 刷题模式会因此报错（下面那条用例），但记忆分支根本不看 masteredIds：
    // 旧数据 / 改过题库之后盘上留下的脏 id 不该让导出挂掉
    const state = baseState({
      progress: { m1: createReviewProgress(BASE_TIME) },
      settings: createDefaultMemorySettings(),
    });
    state.masteredIds = ["已经没有这道卡了"];

    const encoded = await exportProgress(state, HASH, QUESTIONS);
    const decoded = await importProgress(encoded, HASH, QUESTIONS);
    expect(Object.keys(decoded.memory!.progress)).toEqual(["m1"]);
  });

  it("刷题模式仍然严格要求 masteredIds 都在题库里", async () => {
    const state = baseState(undefined);
    state.masteredIds = ["已经没有这道卡了"];
    await expect(exportProgress(state, HASH, QUESTIONS)).rejects.toThrow(
      /题库中不存在的题目 id/,
    );
  });

  it("进度里出现题库不存在的 id 时，报错说清楚是「题库和进度对不上」", async () => {
    const state = baseState({
      progress: { gone: createLearningProgress(1) },
      settings: createDefaultMemorySettings(),
    });
    await expect(exportProgress(state, HASH, QUESTIONS)).rejects.toThrow(
      /请确认这份进度属于当前题库/,
    );
  });
});

describe("记忆模式进度：大进度也不会卡住", () => {
  it("2000 道卡的进度能在超时内导出并原样导回", async () => {
    const bigQuestions = Array.from({ length: 2000 }, (_, i) => ({
      id: `m${i}`,
      question: `q${i}`,
      answer: `a${i}`,
    }));
    const progress: Record<
      string,
      ReturnType<typeof createReviewProgress>
    > = {};
    for (let i = 0; i < 2000; i++) {
      progress[`m${i}`] = {
        ...createReviewProgress(BASE_TIME),
        level: (i % 6) + 1,
        lapses: i % 3,
      };
    }

    // 超时保护：读写顺序写错时（先 await write 再读）Web Streams 会永久挂住
    const encoded = await Promise.race([
      exportProgress(
        baseState({ progress, settings: createDefaultMemorySettings() }),
        HASH,
        bigQuestions,
      ),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("导出超时（疑似流背压死锁）")), 4000),
      ),
    ]);

    const decoded = await importProgress(encoded, HASH, bigQuestions);
    expect(Object.keys(decoded.memory!.progress)).toHaveLength(2000);
    expect(decoded.memory!.progress.m1999).toEqual(progress.m1999);
  });
});

async function encodeRawPayload(compact: unknown[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(compact));
  const compressed = await deflateRaw(bytes);
  return `${HASH}.${toBase64url(compressed)}`;
}

describe("严格解码校验（防畸形或重复索引静默覆盖）", () => {
  it("活动池存在重复题目索引时报错", async () => {
    const token = await encodeRawPayload([
      10,
      QUESTIONS.length,
      "0",
      [
        [0, 1, 0, 1, 1],
        [0, 2, 0, 2, 1],
      ],
      3,
      0,
      [25, 3, 2, 0, 1],
      [0, 0],
      "0",
    ]);
    await expect(importProgress(token, HASH, QUESTIONS)).rejects.toThrow(
      /活动池存在重复题目索引/,
    );
  });

  it("记忆模式进度存在重复题目索引时报错", async () => {
    const token = await encodeRawPayload([
      10,
      QUESTIONS.length,
      "",
      [],
      0,
      0,
      [25, 3, 2, 0, 1],
      [0, 0],
      "",
      [
        [
          [0, 0, 0, 1, 0, 0],
          [0, 2, 0, 0, 0, 0],
        ],
        [6, 10, 0, 0.9],
        [],
      ],
    ]);
    await expect(importProgress(token, HASH, QUESTIONS)).rejects.toThrow(
      /记忆模式存在重复题目索引/,
    );
  });

  it("v10 条目长度与状态不匹配（如 learning 携带 9 元组）时报错", async () => {
    const token = await encodeRawPayload([
      10,
      QUESTIONS.length,
      "",
      [],
      0,
      0,
      [25, 3, 2, 0, 1],
      [0, 0],
      "",
      [[[0, 0, 0, 1, 0, 0, 3.2, 5.0, BASE_TIME]], [6, 10, 0, 0.9], []],
    ]);
    await expect(importProgress(token, HASH, QUESTIONS)).rejects.toThrow(
      /长度与状态不匹配/,
    );
  });

  it("记忆模式设置字段类型非法时报错", async () => {
    const badGraduate = await encodeRawPayload([
      10,
      QUESTIONS.length,
      "",
      [],
      0,
      0,
      [25, 3, 2, 0, 1],
      [0, 0],
      "",
      [[], ["bad", 10, 0, 0.9], []],
    ]);
    await expect(importProgress(badGraduate, HASH, QUESTIONS)).rejects.toThrow(
      /毕业参数格式错误/,
    );

    const badRetention = await encodeRawPayload([
      10,
      QUESTIONS.length,
      "",
      [],
      0,
      0,
      [25, 3, 2, 0, 1],
      [0, 0],
      "",
      [[], [6, 10, 0, "0.9"], []],
    ]);
    await expect(importProgress(badRetention, HASH, QUESTIONS)).rejects.toThrow(
      /目标留存率格式错误/,
    );
  });

  it("expectedMode 校验阻止跨模式导入进度", async () => {
    const memoryEncoded = await exportProgress(
      baseState({
        progress: { m1: createLearningProgress(1) },
        settings: createDefaultMemorySettings(),
      }),
      HASH,
      QUESTIONS,
    );
    const quizEncoded = await exportProgress(
      baseState(undefined),
      HASH,
      QUESTIONS,
    );

    await expect(
      importProgress(memoryEncoded, HASH, QUESTIONS, { expectedMode: "quiz" }),
    ).rejects.toThrow(/属于记忆模式，无法导入到刷题模式题库/);

    await expect(
      importProgress(quizEncoded, HASH, QUESTIONS, { expectedMode: "memory" }),
    ).rejects.toThrow(/属于刷题模式，无法导入到记忆模式题库/);

    const okMemory = await importProgress(memoryEncoded, HASH, QUESTIONS, {
      expectedMode: "memory",
    });
    expect(okMemory.memory?.progress.m1?.streak).toBe(1);

    const okQuiz = await importProgress(quizEncoded, HASH, QUESTIONS, {
      expectedMode: "quiz",
    });
    expect(okQuiz.memory).toBeUndefined();
  });

  it("decodeBankSettings 导入时将越界数值钳制到合法范围", async () => {
    // activePoolSize=0 (min 5), correctStreakToMaster=0 (min 1), correctStreakAfterMistake=0 (min 1)
    const underflow = await encodeRawPayload([
      10,
      QUESTIONS.length,
      "0",
      [],
      0,
      0,
      [0, 0, 0, "random", 0],
      [0, 0],
      "0",
    ]);
    const decodedLow = await importProgress(underflow, HASH, QUESTIONS);
    expect(decodedLow.settings.activePoolSize).toBe(5);
    expect(decodedLow.settings.correctStreakToMaster).toBe(1);
    expect(decodedLow.settings.correctStreakAfterMistake).toBe(1);

    // 超上界：activePoolSize=999 (max 100), correctStreakToMaster=99 (max 10), correctStreakAfterMistake=99 (max 20)
    const overflow = await encodeRawPayload([
      10,
      QUESTIONS.length,
      "0",
      [],
      0,
      0,
      [999, 99, 99, "sequential", 1],
      [0, 0],
      "0",
    ]);
    const decodedHigh = await importProgress(overflow, HASH, QUESTIONS);
    expect(decodedHigh.settings.activePoolSize).toBe(100);
    expect(decodedHigh.settings.correctStreakToMaster).toBe(10);
    expect(decodedHigh.settings.correctStreakAfterMistake).toBe(20);
  });

  it("未迁移旧 reviewing 卡携带 fuzzy: true 时导出再导入完整保留", async () => {
    const legacyFuzzyReviewing: MemoryStoredState = {
      progress: {
        m1: {
          state: "reviewing",
          level: 1,
          streak: 0,
          nextDue: addDays(BASE_TIME, 1),
          lapses: 0,
          fuzzy: true,
        },
      },
      settings: createDefaultMemorySettings(),
    };

    const encoded = await exportProgress(
      baseState(legacyFuzzyReviewing),
      HASH,
      QUESTIONS,
    );
    const decoded = await importProgress(encoded, HASH, QUESTIONS);
    expect(decoded.memory?.progress.m1).toEqual(
      legacyFuzzyReviewing.progress.m1,
    );
  });

  it("decodeMemoryPayload 经 normalizeMemoryProgress 净化越界 stability、无效 lastReview 与 reviewing level=0", async () => {
    const token = await encodeRawPayload([
      10,
      QUESTIONS.length,
      "",
      [],
      0,
      0,
      [25, 3, 4, "random", 0],
      [0, 0],
      "",
      [
        [
          // reviewing：level=0（应收敛到 1）、streak=2（应清零）、stability=999999（应钳位到 100000）、lastReview=0（应丢弃）
          [0, 1, 0, 2, addDays(BASE_TIME, 1), 0, 999999, 5.1234, 0],
        ],
        [4, 10, 0, 0.9],
        [],
      ],
    ]);

    const decoded = await importProgress(token, HASH, QUESTIONS);
    expect(decoded.memory?.progress.m1).toEqual({
      state: "reviewing",
      level: 1,
      streak: 0,
      nextDue: addDays(BASE_TIME, 1),
      lapses: 0,
      stability: 100000,
      difficulty: 5.12,
    });
  });

  it("v10 mastered 条目携带 7 元组时报错", async () => {
    const token = await encodeRawPayload([
      10,
      QUESTIONS.length,
      "",
      [],
      0,
      0,
      [25, 3, 4, "random", 0],
      [0, 0],
      "",
      [[[0, 2, 0, 0, 0, 0, 1]], [4, 10, 0, 0.9], []],
    ]);

    await expect(importProgress(token, HASH, QUESTIONS)).rejects.toThrow(
      /长度与状态不匹配/,
    );
  });
});
