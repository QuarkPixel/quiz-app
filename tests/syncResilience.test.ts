// @vitest-environment node
/**
 * 云同步容错与账本健壮性测试：
 *   - 远端分片 / `_general.json` 损坏或无法解码时整轮停手，修好后恢复
 *   - 账本（`quiz_app_sync_meta`）不含题目全文，且三方合并仍能读到基准 state
 *   - 账本写入遇到配额满时明确进入 error 状态而非静默空转
 */

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import { SyncHarness } from "./helpers/syncSupport";
import { decodePayload } from "@/features/sync/payload";
import {
  GIST_GENERAL_FILE,
  shardFileName,
  shardIndexOf,
} from "@/features/sync/types";

const HASH_A = "aaaabbbbccccdddd";

describe("云端损坏停手与账本体积", () => {
  let h: SyncHarness;

  beforeAll(async () => {
    h = new SyncHarness();
    await h.start();
  });
  afterAll(async () => {
    await h.stop();
  });
  beforeEach(() => {
    h.reset();
  });

  async function syncedDeviceWithUnsyncedWork(): Promise<string> {
    h.freshDevice("A");
    h.seedBank(HASH_A, "题库一", "第一版");
    h.setActive(HASH_A);
    h.open("A");
    await h.on("A", (engine) => engine.sync());
    const gistId = h.store("A").value.gistId;
    h.save("A");

    h.engine("A");
    const raw = JSON.parse(
      localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}",
    );
    localStorage.setItem(
      `quiz_app_state_${HASH_A}`,
      JSON.stringify({ ...raw, currentRound: 7 }),
    );
    h.tick();
    h.save("A");
    return gistId;
  }

  test("分片解不开：不删本地题库、不动未同步进度、状态报错；修好后照常补传", async () => {
    const gistId = await syncedDeviceWithUnsyncedWork();
    const shard = shardFileName(shardIndexOf(HASH_A));
    const good = h.cloudFiles(gistId)[shard]!;

    h.fake.put(gistId, shard, "!!! not a payload !!!");
    h.engine("A");
    const outcome = await h.on("A", (engine) => engine.sync());

    expect(outcome.removed).toBe(0);
    expect(outcome.pulled).toBe(0);
    expect(outcome.pushed).toBe(0);
    expect(h.localQuestionText(HASH_A)).not.toBeNull();
    const state = JSON.parse(
      localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}",
    );
    expect(state.currentRound).toBe(7);
    expect(h.engine("A").status.phase).toBe("error");

    // 云端恢复后不再死锁
    h.fake.put(gistId, shard, good);
    h.engine("A");
    const healed = await h.on("A", (engine) => engine.sync());
    expect(healed.pushed).toBe(1);
    expect(h.engine("A").status.phase).not.toBe("error");
    const cloud = (await h.cloudShard(gistId, HASH_A))?.banks[HASH_A]
      ?.state as {
      currentRound: number;
    };
    expect(cloud.currentRound).toBe(7);
  });

  test("_general.json 解不开：不清空两边设置且不覆盖云端坏文件", async () => {
    const gistId = await syncedDeviceWithUnsyncedWork();
    const before = JSON.parse(localStorage.getItem("quiz_app_general") ?? "{}");

    h.fake.put(gistId, GIST_GENERAL_FILE, "!!! not a payload !!!");
    h.engine("A");
    const outcome = await h.on("A", (engine) => engine.sync());

    expect(outcome.settingsChanged).toBe(false);
    const after = JSON.parse(localStorage.getItem("quiz_app_general") ?? "{}");
    expect(after.defaultSettings).toEqual(before.defaultSettings);
    expect(after.globalSettings).toEqual(before.globalSettings);
    expect(after.library).toEqual(before.library);
    expect(h.cloudFiles(gistId)[GIST_GENERAL_FILE]).toBe(
      "!!! not a payload !!!",
    );
    expect(await decodePayload("garbage")).toBeNull();
  });

  test("账本体积不随题目全文增长，且瘦身后三方合并仍正常工作", async () => {
    const bigQuestions = Array.from({ length: 300 }, (_, i) => ({
      id: `q${i}`,
      type: "memory",
      question: `第 ${i} 题的题干。`.repeat(3),
      answer: `第 ${i} 题的答案。`.repeat(2),
    }));

    h.freshDevice("A");
    h.seedBank(HASH_A, "题库一", "x");
    localStorage.setItem(
      `quiz_app_questions_${HASH_A}`,
      JSON.stringify(bigQuestions),
    );
    h.tick();
    h.setActive(HASH_A);
    h.open("A");
    await h.on("A", (engine) => engine.sync());

    const questionsBytes = localStorage.getItem(
      `quiz_app_questions_${HASH_A}`,
    )!.length;
    const metaBytes = localStorage.getItem("quiz_app_sync_meta")!.length;
    expect(metaBytes).toBeLessThan(questionsBytes / 4);

    const meta = JSON.parse(localStorage.getItem("quiz_app_sync_meta") ?? "{}");
    const row = meta.rows[`bank:${HASH_A}`];
    expect(row?.snapshot).toBeDefined();
    expect("questions" in row.snapshot).toBe(false);

    // 验证瘦身后的三方合并（B 更高 rev 胜出）
    const gistId = h.store("A").value.gistId;
    h.save("A");
    h.freshDevice("B");
    h.open("B", { gistId });
    await h.on("B", (engine) => engine.sync());
    h.save("B");

    const study = (progress: Record<string, unknown>) => {
      const raw = JSON.parse(
        localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}",
      );
      localStorage.setItem(
        `quiz_app_state_${HASH_A}`,
        JSON.stringify({ ...raw, memory: { ...(raw.memory ?? {}), progress } }),
      );
      h.tick();
    };
    const card = (level: number, nextDue: number, rev: number) => ({
      state: "reviewing",
      level,
      streak: 0,
      nextDue,
      lapses: 0,
      rev,
    });

    h.engine("A");
    study({ q1: card(3, 111, 5000) });
    h.save("A");
    h.engine("B");
    study({ q1: card(5, 222, 6000) });
    h.save("B");

    // 验证瘦身后的单边/双边判定：两边都改时进入 conflict，选保留云端后整份覆盖
    h.engine("B");
    await h.on("B", (engine) => engine.sync());
    h.engine("A");
    const conflicted = await h.on("A", (engine) => engine.sync());
    expect(conflicted.conflicts).toEqual([HASH_A]);

    await h.on("A", (engine) => engine.resolveConflict(HASH_A, "keepRemote"));
    h.engine("A");
    const state = JSON.parse(
      localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}",
    );
    expect(state.memory.progress.q1.level).toBe(5);
    expect(state.memory.progress.q1.nextDue).toBe(222);
  });
});

describe("账本写失败（配额满）", () => {
  test("写不进去时状态变成错误，而不是安静地报「已同步」", async () => {
    vi.resetModules();

    const original = localStorage.setItem.bind(localStorage);
    localStorage.setItem = ((key: string, value: string) => {
      if (key.startsWith("quiz_app_sync_meta")) {
        throw new DOMException("QuotaExceededError", "QuotaExceededError");
      }
      return original(key, value);
    }) as typeof localStorage.setItem;

    try {
      const { SyncHarness: FreshHarness } =
        await import("./helpers/syncSupport");
      const h = new FreshHarness();
      await h.start();
      h.freshDevice("A");
      h.seedBank(HASH_A, "题库一", "x");
      h.setActive(HASH_A);
      h.open("A");

      await h.on("A", (engine) => engine.sync());

      expect(h.engine("A").status.phase).toBe("error");
      expect(h.engine("A").status.message ?? "").toMatch(/存储/);
      expect(h.localQuestionText(HASH_A)).not.toBeNull();
      await h.stop();
    } finally {
      localStorage.setItem = original as typeof localStorage.setItem;
    }
  });

  test("拉取下载中途遇 QuotaExceededError 时原子回滚 general 与半截题库", async () => {
    vi.resetModules();

    const original = localStorage.setItem.bind(localStorage);
    let failOnGeneralWrite = false;
    localStorage.setItem = ((key: string, value: string) => {
      if (failOnGeneralWrite && key === "quiz_app_general") {
        failOnGeneralWrite = false;
        throw new DOMException("QuotaExceededError", "QuotaExceededError");
      }
      return original(key, value);
    }) as typeof localStorage.setItem;

    try {
      const { SyncHarness: FreshHarness } =
        await import("./helpers/syncSupport");
      const h = new FreshHarness();
      await h.start();

      // A 端先上传题库 B 到云端
      h.freshDevice("A");
      const a = h.open("A");
      h.seedBank("eeeeffff00001111", "云端新库", "q-remote");
      await a.sync();
      const gistId = h.store("A").value.gistId;
      h.save("A");

      // B 端已有本地题库 A，拉取云端时在写 general 阶段触发配额溢出
      h.freshDevice("B");
      const b = h.open("B", { gistId });
      h.seedBank(HASH_A, "本地旧库", "q-local");
      const prevGeneral = localStorage.getItem("quiz_app_general");
      const prevQuestionsA = localStorage.getItem(
        `quiz_app_questions_${HASH_A}`,
      );

      failOnGeneralWrite = true;
      await b.pullRemote();

      expect(b.status.phase).toBe("error");
      // 回滚后：原有题库与 general 完好，半截下载的云端新库已被清除
      expect(localStorage.getItem("quiz_app_general")).toBe(prevGeneral);
      expect(localStorage.getItem(`quiz_app_questions_${HASH_A}`)).toBe(
        prevQuestionsA,
      );
      expect(
        localStorage.getItem("quiz_app_questions_eeeeffff00001111"),
      ).toBeNull();
      await h.stop();
    } finally {
      localStorage.setItem = original as typeof localStorage.setItem;
    }
  });
});
