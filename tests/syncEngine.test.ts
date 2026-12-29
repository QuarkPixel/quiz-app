/**
 * 同步引擎的端到端测试：真模块 + 内存里的 Gitee 替身，跑完整的推送 / 拉取。
 *
 * 这一层是护栏：单测覆盖了合并判定、契约测试覆盖了请求形状，但
 * 「推上去之后拉下来，本地到底变没变」「状态行报的数字对不对」只有这里能验。
 * 线上坏过的几条（上传 0 / 云端 0 个文件 / 新设备清空云端题库列表）
 * 都已经变成这里的用例。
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

import { SyncEngine } from "@/features/sync/engine.svelte";
import { activeWork } from "@/features/sync/activeWork.svelte";
import { loadSyncMeta } from "@/features/sync/storage";
import { encodePayload, decodePayload } from "@/features/sync/payload";
import { stableHash } from "@/features/sync/collect";
import {
  GIST_GENERAL_FILE,
  bankRowKey,
  shardFileName,
  shardIndexOf,
} from "@/features/sync/types";
import { SyncHarness } from "./helpers/syncSupport";

const HASH_A = "aaaabbbbccccdddd";
const HASH_B = "eeeeffff00001111";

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
  // 「用户正在做哪个题库」是模块级单例，跨用例会互相影响
  activeWork.reset();
});

describe("引擎（端到端，对着替身）", () => {
  test("第一次同步：建一条 Gist，把本地题库推上去，状态行的数字是对的", async () => {
    h.freshDevice("A");
    const engine = h.open("A");
    h.seedBank(HASH_A, "英语短语", "make progress");

    const outcome = await engine.sync();
    h.save("A");

    expect(outcome.pushed).toBe(1);
    // 云端原来没有这个题库 → 算「新增」，不算「上传」（两个数不能重复计）
    expect(outcome.newOnCloud).toBe(1);
    expect(outcome.newLocally).toBe(0);
    expect(outcome.removed).toBe(0);
    const gistId = h.store("A").value.gistId;
    expect(gistId).toBeTruthy();

    const shard = await h.cloudShard(gistId, HASH_A);
    expect(shard?.banks[HASH_A]?.name).toBe("英语短语");
    expect(shard?.banks[HASH_A]?.questions).toHaveLength(2);

    // 「云端 N 个题库 / M 个文件」必须真的记下来（线上表现：永远 0）
    expect(engine.status.remoteBanks).toBe(1);
    expect(engine.status.remoteCount).toBeGreaterThan(0);
    expect(engine.status.message).toBe("新增 1");
  });

  test("第二次同步：没改动就报「题库没有改动」，不会重复上传", async () => {
    h.freshDevice("A");
    const engine = h.open("A");
    h.seedBank(HASH_A, "英语短语", "make progress");
    await engine.sync();
    h.tick();
    h.save("A");

    const again = await engine.sync();
    h.save("A");

    expect(again.pushed).toBe(0);
    expect(again.pulled).toBe(0);
    expect(again.conflicts).toEqual([]);
    // 四件事都没发生时的说法（见 `describeSyncResult`）
    expect(engine.status.message).toBe("题库没有改动");
  });

  test("同一设备：本地是超集时只上传，云端一个字节都不写回本地", async () => {
    // 用户报过的那条：「我就一台设备，为什么同步会把云端写回本地」。
    // 判定只看内容：本地改了进度、云端还是旧的那份 → `upload`，本地只读。
    h.freshDevice("A");
    const engine = h.open("A");
    h.seedBank(HASH_A, "英语短语", "make progress");
    await engine.sync();
    h.tick();
    h.save("A");

    h.studyBank(HASH_A, 3);
    const before = localStorage.getItem(`quiz_app_state_${HASH_A}`);

    const outcome = await engine.sync();
    h.save("A");
    expect(outcome.pushed).toBe(1);
    expect(outcome.pulled).toBe(0);
    // 上传不改本地：盘上那份必须**逐字节**保持原样
    expect(localStorage.getItem(`quiz_app_state_${HASH_A}`)).toBe(before);

    // 再同步一次：两边已经一致 → 什么都不做，本地仍然原样
    const again = await engine.sync();
    expect(again.pushed).toBe(0);
    expect(again.pulled).toBe(0);
    expect(localStorage.getItem(`quiz_app_state_${HASH_A}`)).toBe(before);
  });

  test("云端更新、用户没在做 → 直接落地，不弹窗", async () => {
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "题库一", "first");
    await a.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    h.freshDevice("B");
    const b = h.open("B", { gistId });
    await b.sync();
    h.tick();
    h.save("B");

    // A 又改了进度并传上去
    h.use("A");
    h.studyBank(HASH_A, 5);
    await a.sync();
    h.tick();
    h.save("A");

    // B 没在做这个题库（`activeWork` 为空）→ 静默落地
    h.use("B");
    const outcome = await b.sync();
    expect(outcome.pulled).toBe(1);
    expect(outcome.awaiting).toEqual([]);
    expect(b.prompt).toBeNull();

    h.save("B");
  });

  test("云端更新、用户正在做题 → 先弹窗问，确认后才写本地", async () => {
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "题库一", "first");
    await a.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    h.freshDevice("B");
    const b = h.open("B", { gistId });
    await b.sync();
    h.tick();
    h.save("B");

    h.use("A");
    h.studyBank(HASH_A, 5);
    await a.sync();
    h.tick();
    h.save("A");

    // B 上用户已经在这个题库里作答（例如选了一个选项还没提交）
    h.use("B");
    const leave = activeWork.enter(HASH_A);
    activeWork.setBusy(HASH_A, true);
    const before = localStorage.getItem(`quiz_app_state_${HASH_A}`);

    const outcome = await b.sync();
    expect(outcome.awaiting).toEqual([HASH_A]);
    expect(outcome.pulled).toBe(0);
    expect(b.prompt?.kind).toBe("remote-write");
    // 用户没确认之前，本地一个字都不许改
    expect(localStorage.getItem(`quiz_app_state_${HASH_A}`)).toBe(before);

    const applied = await b.acceptRemoteWrite();
    expect(applied.pulled).toBe(1);
    expect(b.prompt).toBeNull();
    expect(localStorage.getItem(`quiz_app_state_${HASH_A}`)).not.toBe(before);

    leave();
    activeWork.reset();
    h.save("B");
  });

  test("导入新题库后再同步：报「新增 1」，云端真的多出这个题库", async () => {
    // 线上 bug：`execute` 把 `recordPushed` 的返回值丢了，明明传上去了却报
    // 「上传 0 · 下载 0」，用户以为同步没工作。现在按四件事分别数。
    h.freshDevice("A");
    const engine = h.open("A");
    h.seedBank(HASH_A, "题库一", "first");
    await engine.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    h.seedBank(HASH_B, "题库二", "second");
    const outcome = await engine.sync();
    h.save("A");

    expect(outcome.pushed).toBe(1);
    expect(await h.cloudBanks(gistId)).toEqual(
      expect.arrayContaining([HASH_A, HASH_B]),
    );
  });

  test("云端有、本地没有的题库 → 拉下来，并且进题库列表", async () => {
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "英语短语", "make progress");
    await a.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    // 设备 B：全新 localStorage，同一串令牌、同一个 gistId
    h.freshDevice("B");
    const b = h.open("B", { gistId });

    const outcome = await b.sync();
    h.save("B");

    expect(outcome.pulled).toBe(1);
    expect(h.localQuestionText(HASH_A)).toContain("make progress");
    // 题库列表是侧边栏的唯一入口，不进列表等于看不见
    expect(h.localLibrary().map((x) => x.id)).toContain(HASH_A);
    // 基准线按题库记
    expect(loadSyncMeta().rows[bankRowKey(HASH_A)]).toBeDefined();
  });

  test("刷题之后同步：只推这个题库，云端的进度跟着变", async () => {
    h.freshDevice("A");
    const engine = h.open("A");
    h.seedBank(HASH_A, "题库一", "first");
    await engine.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    h.studyBank(HASH_A, 7);
    const outcome = await engine.sync();
    h.save("A");

    expect(outcome.pushed).toBe(1);
    const shard = await h.cloudShard(gistId, HASH_A);
    expect(shard?.banks[HASH_A]?.state).toMatchObject({ currentRound: 7 });
  });

  test("本地删题库 → 云端那一份也回收，空掉的分片文件跟着消失", async () => {
    h.freshDevice("A");
    const engine = h.open("A");
    h.seedBank(HASH_A, "题库一", "first");
    await engine.sync();
    const gistId = h.store("A").value.gistId;
    const shardName = shardFileName(shardIndexOf(HASH_A));
    expect(h.cloudFiles(gistId)[shardName]).toBeDefined();
    h.tick();
    h.save("A");

    h.deleteBank(HASH_A);
    await engine.sync();
    h.save("A");

    expect(await h.cloudBanks(gistId)).toEqual([]);
    expect(h.cloudFiles(gistId)[shardName]).toBeUndefined();
    expect(Object.keys(h.cloudFiles(gistId))).toEqual([GIST_GENERAL_FILE]);
  });

  test("云端删掉的题库，本地再同步时跟着删（连列表条目一起）", async () => {
    h.freshDevice("A");
    const engine = h.open("A");
    h.seedBank(HASH_A, "题库一", "first");
    h.seedBank(HASH_B, "题库二", "second");
    await engine.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    // 模拟另一台设备把题库 A 删掉并推上去
    const shard = await h.cloudShard(gistId, HASH_A);
    const remaining = { banks: { [HASH_B]: shard?.banks[HASH_B] } };
    h.fake.put(
      gistId,
      shardFileName(shardIndexOf(HASH_A)),
      await encodePayload(remaining),
    );
    const general = await h.cloudGeneral(gistId);
    h.fake.put(
      gistId,
      GIST_GENERAL_FILE,
      await encodePayload({
        ...general,
        library: (general?.library ?? []).filter(
          (entry) => entry.id !== HASH_A,
        ),
      }),
    );

    await engine.sync();
    h.save("A");

    expect(h.localQuestionText(HASH_A)).toBeNull();
    expect(h.localLibrary().map((x) => x.id)).toEqual([HASH_B]);
  });

  test("「用本地覆盖云端」：云端换成和本地一模一样", async () => {
    h.freshDevice("A");
    const engine = h.open("A");
    h.seedBank(HASH_A, "题库一", "第一版");
    await engine.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    h.deleteBank(HASH_A);
    h.seedBank(HASH_A, "题库一", "第二版");
    await engine.pushLocal();
    h.save("A");

    const shard = await h.cloudShard(gistId, HASH_A);
    expect(shard?.banks[HASH_A]?.questions[0]).toMatchObject({
      question: "第二版",
    });
  });

  test("「用云端覆盖本地」：本地被换回云端那份", async () => {
    h.freshDevice("A");
    const engine = h.open("A");
    h.seedBank(HASH_A, "题库一", "云端版");
    await engine.sync();
    h.tick();
    h.save("A");

    h.studyBank(HASH_A, 99);
    await engine.pullRemote();
    h.save("A");

    const state = localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "";
    expect(state).not.toContain("99");
    expect(h.localQuestionText(HASH_A)).toContain("云端版");
  });

  test("测试连接：报出云端的题库数与文件数（顺手回填 gistUrl）", async () => {
    h.freshDevice("A");
    const engine = h.open("A");
    h.seedBank(HASH_A, "题库一", "first");
    await engine.sync();
    h.save("A");

    const result = await engine.testConnection();
    h.save("A");

    expect(result.ok).toBe(true);
    expect(result.bankCount).toBe(1);
    expect(result.fileCount).toBeGreaterThan(0);
    expect(engine.status.remoteBanks).toBe(1);
    expect(h.store("A").value.gistUrl).toBeTruthy();
  });

  test("测试连接不是同步：「上次同步」的时间不许跟着跳", async () => {
    // 线上疑问：「点一下测试连接，卡片上的『上次同步』就变成刚刚，
    // 它是不是偷偷同步了一次？」——没有。自检只读云端，所以 lastSyncAt 必须不动。
    h.freshDevice("A");
    const engine = h.open("A", { gistId: "" });
    h.seedBank(HASH_A, "题库一", "first");

    await engine.sync();
    h.tick();
    h.save("A");
    const syncedAt = engine.status.lastSyncAt;
    expect(syncedAt, "真的同步过才会有这个时间").toBeGreaterThan(0);

    h.tick();
    const result = await engine.testConnection();
    h.save("A");

    expect(result.ok).toBe(true);
    expect(
      engine.status.lastSyncAt,
      "自检只读云端，一个字节都没写，不该算「同步过」",
    ).toBe(syncedAt);
    // 但它该更新的东西照旧更新：云端有多少题库、gist 地址
    expect(engine.status.remoteBanks).toBe(1);
    expect(h.store("A").value.gistUrl).toBeTruthy();
  });

  test("两种自检不是一回事：展示模式查目标，编辑模式只验令牌", async () => {
    // 线上卡死过：目标仓库被删之后，编辑态的「测试连接」也跟着失败，
    // 于是「改不了 → 存不了」，钥匙被锁在门里面。
    h.freshDevice("A");
    const engine = h.open("A", { gistId: "gone-forever" });

    // 展示模式：令牌 + 目标都要查 → 目标不在就如实报
    const display = await engine.testConnection();
    expect(display.ok).toBe(false);
    expect(engine.targetMissing).toBe(true);

    // 编辑模式：只验令牌 → 通过；而且不许把「目标不存在」这个状态抹掉
    const draft = await engine.testConnection("tok");
    expect(draft.ok, "令牌是好的就该通过").toBe(true);
    expect(engine.targetMissing, "草稿自检没看目标，不能改这个状态").toBe(true);
  });

  test("目标被删之后还能换：编辑态自检通过 → 选新建 → 保存 → 同步成功", async () => {
    h.freshDevice("A");
    const engine = h.open("A", { gistId: "gone-forever" });
    h.seedBank(HASH_A, "题库一", "first");

    // 编辑态自检只验令牌：能过，才谈得上换目标
    await engine.testConnection("tok");

    // 用户选了「新建」→ 配置里 gistId 变空 → 同步建一条新的
    engine.selectGist("");
    const outcome = await engine.sync();
    h.save("A");

    expect(h.store("A").value.gistId).toBeTruthy();
    expect(h.store("A").value.gistId).not.toBe("gone-forever");
    expect(outcome.pushed).toBe(1);
    expect(engine.targetMissing, "换了目标就不再是「已删除」").toBe(false);
  });

  test("草稿令牌自检：不写配置、也不动引擎状态（没点保存就不该生效）", async () => {
    // 面板的编辑态把令牌当草稿传进来试。以前它先 `update({token})` 落盘再试，
    // 于是「没点保存，刷新一下令牌也被换了」。
    h.freshDevice("A");
    const engine = h.open("A", { gistId: "" });
    const before = { ...engine.status };

    const wrong = await engine.testConnection("wrong-token");
    expect(wrong.ok).toBe(false);

    expect(h.store("A").value.token, "草稿令牌不该被写进配置").toBe("tok");
    expect(engine.status.phase, "草稿自检失败不该把引擎标成报错").toBe(
      before.phase,
    );
    expect(engine.status.message).toBe(before.message);

    // 草稿对的时候也一样：只回报结果
    const right = await engine.testConnection("tok");
    expect(right.ok).toBe(true);
    expect(h.store("A").value.token).toBe("tok");
    expect(engine.status.message).toBe(before.message);
  });

  test("删掉云端某条代码片段：删的是给的那条，不是配置里那条", async () => {
    h.freshDevice("A");
    const engine = h.open("A");
    h.seedBank(HASH_A, "题库一", "first");
    await engine.sync();
    const keep = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    // 再造一条（把本地记的 id 丢掉，同步时就会新建一条），旧的先留着别删
    h.store("A").update({ gistId: "" });
    await engine.sync();
    const extra = h.store("A").value.gistId;
    expect(extra).not.toBe(keep);
    expect(h.fake.has(keep)).toBe(true);

    await engine.deleteGist(keep);
    h.save("A");

    expect(h.fake.has(keep)).toBe(false);
    expect(h.fake.has(extra), "配置里那条不该被牵连").toBe(true);
    expect(h.store("A").value.gistId).toBe(extra);
  });

  test("从老格式升级：只有文件级基准时也能判方向，并在这一轮换成题库行", async () => {
    // 线上已经同步过的设备升级上来时，元数据里只有 `banks-N.json`（文件级）。
    // 那时候还没有「逐题库」的概念，所以第一次同步必须靠文件级基准兜底，
    // 而且这一轮结束后要把它换成题库行，否则永远停在老格式上。
    h.freshDevice("A");
    const engine = h.open("A");
    h.seedBank(HASH_A, "题库一", "first");
    await engine.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    // 把元数据改回老格式：删掉题库行，留一条文件行
    const shardName = shardFileName(shardIndexOf(HASH_A));
    const raw = h.cloudFiles(gistId)[shardName];
    const json = await decodePayload(raw);
    const legacyHash = stableHash(JSON.parse(json as string));
    localStorage.setItem(
      "quiz_app_sync_meta",
      JSON.stringify({
        lastSyncedAt: Date.now(),
        bootstrapped: true,
        rows: {
          [shardName]: {
            remoteHash: legacyHash,
            syncedAt: Date.now(),
            remoteUpdatedAt: 0,
          },
        },
      }),
    );
    h.tick();
    h.save("A");

    // 本地改了进度且没有题库行基准：进入冲突，用户选保留本地后上传并升级为题库行
    h.studyBank(HASH_A, 6);
    const first = await engine.sync();
    expect(first.conflicts).toEqual([HASH_A]);

    const outcome = await engine.resolveConflict(HASH_A, "keepLocal");
    h.save("A");

    expect(outcome.pushed).toBe(1);
    expect(
      (await h.cloudShard(gistId, HASH_A))?.banks[HASH_A]?.state,
    ).toMatchObject({ currentRound: 6 });

    // 元数据换成题库行，文件行被清掉
    const meta = loadSyncMeta();
    expect(meta.rows[bankRowKey(HASH_A)]).toBeDefined();
    expect(meta.rows[shardName]).toBeUndefined();
  });

  test("关掉云同步：冲突状态立刻清空，之后一个请求都不再发", async () => {
    // 线上问题：把云同步开关关掉之后，侧边栏还在提示「有冲突待处理」——
    // 因为冲突状态只存在引擎的内存里，关开关时没人去清它。
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "题库一", "first");
    await a.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    h.freshDevice("B");
    const b = h.open("B", { gistId });
    await b.sync();
    h.tick();
    h.save("B");

    // 两边各改各的 → 冲突
    h.engine("A");
    h.editBank(HASH_A, "题库一", "A 改过的题干");
    h.save("A");
    await a.sync();
    h.save("A");

    h.engine("B");
    h.editBank(HASH_A, "题库一", "B 改过的题干");
    h.save("B");
    const conflicted = await b.sync();
    h.save("B");
    expect(conflicted.conflicts).toEqual([HASH_A]);
    expect(b.status.conflicts).toHaveLength(1);

    // 关掉总开关
    const before = h.fake.requests.length;
    h.store("B").update({ enabled: false });

    expect(b.status.conflicts, "冲突提示要跟着关掉").toEqual([]);
    expect(b.status.phase).toBe("disabled");
    expect(b.status.message).toBe("云同步已关闭");

    // 关掉之后任何入口都不该再发请求（online 事件、排上队的防抖、UI 里的按钮）
    await b.sync();
    await b.pushLocal();
    await b.pullRemote();
    expect(h.fake.requests.length, "关掉同步后不该再碰云端").toBe(before);

    // 盘上的基准线不能被清掉：那是下次同步判断「谁改过」的依据
    expect(
      Object.keys(loadSyncMeta().rows).filter((key) => key.startsWith("bank:")),
      "关开关不该抹掉同步记账",
    ).toContain(bankRowKey(HASH_A));
  });

  test("重新打开云同步：先把状态摆正，冲突会重新报出来（数据没被动过）", async () => {
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "题库一", "first");
    await a.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    h.freshDevice("B");
    const b = h.open("B", { gistId });
    await b.sync();
    h.tick();
    h.save("B");

    h.engine("A");
    h.editBank(HASH_A, "题库一", "A 改过的题干");
    h.save("A");
    await a.sync();
    h.save("A");

    h.engine("B");
    h.editBank(HASH_A, "题库一", "B 改过的题干");
    h.save("B");
    await b.sync();
    h.save("B");

    h.store("B").update({ enabled: false });
    expect(b.status.conflicts).toEqual([]);

    // 重新打开：自动对一次账，冲突还在（两边数据确实分叉了，不能假装没事）
    h.store("B").update({ enabled: true, autoSync: true });
    await vi.waitFor(
      () => {
        expect(b.status.conflicts).toHaveLength(1);
      },
      { timeout: 4000 },
    );

    // 谁都没被覆盖：云端还是 A 改的那份题干，本地还是 B 改的那份
    const shard = await h.cloudShard(gistId, HASH_A);
    expect(JSON.stringify(shard?.banks[HASH_A]?.questions)).toContain(
      "A 改过的题干",
    );
    expect(localStorage.getItem(`quiz_app_questions_${HASH_A}`)).toContain(
      "B 改过的题干",
    );
  });

  test("冲突条目带着两个时间点：第一次看到冲突的时间 + 云端那份的上传时间", async () => {
    // 面板上那两行小字就靠它们（见 `SyncSettings` 的冲突块）：
    // 「冲突发生时间」必须是**第一次看到**的那一刻——用户冲突后往往还在继续改，
    // 本地 mtime 会一直往前跑，显示的永远是「刚刚」，等于什么都没说。
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "题库一", "first");
    await a.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    h.freshDevice("B");
    const b = h.open("B", { gistId });
    await b.sync();
    h.tick();
    h.save("B");

    // A 上传一份 → 云端快照的时间就在这之后
    h.engine("A");
    h.editBank(HASH_A, "题库一", "A 改过的题干");
    h.save("A");
    await a.sync();
    h.save("A");

    // 本地是 B 刚改的：冲突这一刻就在这一轮里
    const before = Date.now();
    h.engine("B");
    h.editBank(HASH_A, "题库一", "B 改过的题干");
    h.save("B");
    await b.sync();
    h.save("B");

    const first = b.status.conflicts[0];
    expect(first.bankId).toBe(HASH_A);
    // 两个时间点都得填上。云端那个直接来自 Gitee 的 `updated_at`（替身会给），
    // 不去和本地时钟比大小：替身跑在另一个上下文里，那口钟和这里的 `Date.now()`
    // 不一定对得上（这条用例里就差着一天），比了只会得到一个跟实现无关的红灯。
    expect(first.remoteAt).toBeGreaterThan(0);
    expect(first.detectedAt).toBeGreaterThanOrEqual(before - 1000);
    expect(first.detectedAt).toBeLessThanOrEqual(Date.now());

    // 再对一轮账：冲突还在，但「发生时间」不能被刷成现在——
    // 否则用户继续答题，面板上那个时间就一直往前跳
    const detectedAt = first.detectedAt;
    h.tick(5);
    await b.sync();
    h.save("B");

    expect(b.status.conflicts).toHaveLength(1);
    expect(b.status.conflicts[0].detectedAt).toBe(detectedAt);
  });

  test("「冲突发生时间」落盘：刷新页面之后还是原来那个时间，不是「刚刚」", async () => {
    // 线上问题：这个时间原来只存在引擎内存里，用户一刷新页面它就归零/变成现在，
    // 而那正是他拿来判断「云端那份是不是我改之前的样子」的依据。
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "题库一", "first");
    await a.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    h.freshDevice("B");
    const b = h.open("B", { gistId });
    await b.sync();
    h.tick();
    h.save("B");

    h.engine("A");
    h.editBank(HASH_A, "题库一", "A 改过的题干");
    h.save("A");
    await a.sync();
    h.save("A");

    h.engine("B");
    h.editBank(HASH_A, "题库一", "B 改过的题干");
    h.save("B");
    await b.sync();
    const detectedAt = b.status.conflicts[0].detectedAt!;
    expect(detectedAt).toBeGreaterThan(0);
    h.save("B");

    // 存进的是同步记账那个键（`quiz_app_sync_meta`），跟着题库行一起
    const rows = JSON.parse(
      localStorage.getItem("quiz_app_sync_meta") ?? "{}",
    ) as { conflicts?: Record<string, number> };
    expect(rows.conflicts?.[HASH_A]).toBe(detectedAt);

    // 刷新页面：同一台设备重开一个引擎（localStorage 原样），时间过了一小时
    h.tick(60 * 60 * 1000);
    const reloaded = h.open("B", { gistId });
    await reloaded.sync();
    h.save("B");

    expect(reloaded.status.conflicts).toHaveLength(1);
    expect(reloaded.status.conflicts[0].detectedAt).toBe(detectedAt);
  });

  test("冲突真的解决了之后，那条记录跟着删掉（不许把老时间搬到新冲突上）", async () => {
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "题库一", "first");
    await a.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    h.freshDevice("B");
    const b = h.open("B", { gistId });
    await b.sync();
    h.tick();
    h.save("B");

    h.engine("A");
    h.editBank(HASH_A, "题库一", "A 改过的题干");
    h.save("A");
    await a.sync();
    h.save("A");

    h.engine("B");
    h.editBank(HASH_A, "题库一", "B 改过的题干");
    h.save("B");
    await b.sync();
    h.save("B");

    // 用户在面板上选了「保留本地」
    await b.keepLocal();
    h.save("B");
    expect(b.status.conflicts).toEqual([]);

    const meta = JSON.parse(
      localStorage.getItem("quiz_app_sync_meta") ?? "{}",
    ) as { conflicts?: Record<string, number> };
    expect(
      meta.conflicts?.[HASH_A],
      "基准线已经比记录新了，留着只会把老时间搬到以后的新冲突上",
    ).toBeUndefined();
  });

  test("云端 Gist 被删之后：断开云端再同步会新建一条，本地数据照样上去", async () => {
    h.freshDevice("A");
    const engine = h.open("A");
    h.seedBank(HASH_A, "题库一", "first");
    await engine.sync();
    const store = h.store("A");
    const firstId = store.value.gistId;
    expect(firstId).toBeTruthy();
    h.tick();
    h.save("A");

    // 模拟「那条 Gist 不见了」：指向一个账号里不存在的 id
    store.update({ gistId: "gone-forever" });
    const failed = await engine.sync();
    h.save("A");
    expect(failed.pushed).toBe(0);
    expect(engine.status.phase).toBe("error");
    // 文案只说明事实（原因由通知和卡片上的「已被删除」负责），别写成一段说明
    expect(engine.status.message).toBe("目标仓库不存在");
    expect(engine.targetMissing, "面板靠这个状态位把 id 划掉").toBe(true);

    // 在面板上选「新建」，等于断开（丢掉 id 与记账）→ 再同步就新建一条
    engine.forgetGist();
    const rebuilt = await engine.sync();
    h.save("A");

    const secondId = h.store("A").value.gistId;
    expect(secondId).toBeTruthy();
    expect(secondId).not.toBe("gone-forever");
    expect(rebuilt.pushed).toBe(1);
    expect(await h.cloudBanks(secondId)).toEqual([HASH_A]);
  });

  test("同步跑到一半时清空配置：不许把刚删掉的配置键写回来", async () => {
    h.freshDevice("A");
    const engine = h.open("A", { gistId: "" });
    h.seedBank(HASH_A, "题库一", "first");

    // 这一轮会去建 Gist；就在请求在飞的时候，用户点了「清空配置」
    const running = engine.sync();
    h.store("A").clear();
    expect(localStorage.getItem("quiz_app_sync_config")).toBeNull();
    await running;

    expect(
      localStorage.getItem("quiz_app_sync_config"),
      "在飞的请求不能把键写回来",
    ).toBeNull();
  });

  test("本地什么都没有时不建空的 Gist", async () => {
    h.freshDevice("A");
    const engine = h.open("A");

    const outcome = await engine.sync();
    h.save("A");

    expect(outcome.pushed).toBe(0);
    expect(h.store("A").value.gistId).toBe("");
    expect(engine.status.message).toContain("暂无题库");
  });

  test("状态机回归：首次建云端只发一次 synced；草稿空令牌自检不污染引擎状态；稍后后不再卡在 syncing", async () => {
    h.freshDevice("A");
    const engine = h.open("A", { gistId: "" });
    h.seedBank(HASH_A, "题库一", "v1");

    const events: string[] = [];
    engine.subscribe((e) => events.push(e.kind));

    // 首次建云端：仅发一次 synced
    await engine.sync();
    h.save("A");
    expect(events.filter((k) => k === "synced")).toHaveLength(1);
    const gistId = h.store("A").value.gistId;

    // 草稿空令牌自检：不得污染引擎状态
    const beforePhase = engine.status.phase;
    const draftRes = await engine.testConnection("   ");
    expect(draftRes.ok).toBe(false);
    expect(engine.status.phase).toBe(beforePhase);

    // 远端更新 + 用户正在做题 → 弹窗点「稍后」→ 下一轮 sync 后 phase 应回到 awaiting 而非卡死 syncing
    h.freshDevice("B");
    const engineB = h.open("B", { gistId });
    await engineB.sync();
    h.studyBank(HASH_A, 9);
    await engineB.sync();
    h.save("B");

    const engineA = h.open("A", { gistId });
    const { activeWork } = await import("@/features/sync/activeWork.svelte");
    activeWork.reset();
    const leave = activeWork.enter(HASH_A);
    activeWork.setBusy(HASH_A, true);
    try {
      await engineA.sync();
      expect(engineA.status.phase).toBe("awaiting");
      engineA.dismissPrompt();
      expect(engineA.prompt).toBeNull();

      await engineA.sync();
      expect(engineA.status.phase).toBe("awaiting");
      expect(engineA.prompt).toBeNull();

      // 显式恢复：清空 dismissedWrites 并重新弹出确认
      await engineA.reopenPendingPrompt();
      expect(engineA.status.phase).toBe("awaiting");
      expect(engineA.prompt?.kind).toBe("remote-write");
    } finally {
      leave();
    }
  });

  test("逐库冲突裁决：只裁决一个题库时，剩余冲突仍保留待处理", async () => {
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "题库一", "first-a");
    h.seedBank(HASH_B, "题库二", "first-b");
    await a.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    h.freshDevice("B");
    const b = h.open("B", { gistId });
    await b.sync();
    h.tick();
    h.save("B");

    h.engine("A");
    h.editBank(HASH_A, "题库一", "A 改了一");
    h.editBank(HASH_B, "题库二", "A 改了二");
    h.save("A");
    await a.sync();
    h.save("A");

    h.engine("B");
    h.editBank(HASH_A, "题库一", "B 改了一");
    h.editBank(HASH_B, "题库二", "B 改了二");
    h.save("B");
    await b.sync();
    expect(b.status.conflicts.map((c) => c.bankId).sort()).toEqual(
      [HASH_A, HASH_B].sort(),
    );

    // 仅裁决 HASH_A 为保留本地：HASH_B 仍处于冲突列表
    await b.resolveConflict(HASH_A, "keepLocal");
    expect(b.status.conflicts.map((c) => c.bankId)).toEqual([HASH_B]);

    // 再裁决 HASH_B 为保留云端：两库全部解决
    const done = await b.resolveConflict(HASH_B, "keepRemote");
    expect(done.conflicts).toEqual([]);
    expect(b.status.conflicts).toEqual([]);
  });

  test("冲突裁决期间断网失败后清空未落地裁决：重连后重新冲突提示，不静默覆盖新本地进度", async () => {
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "题库一", "initial");
    h.studyBank(HASH_A, 1);
    await a.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    h.freshDevice("B");
    const b = h.open("B", { gistId });
    await b.sync();
    h.tick();
    h.save("B");

    // A 推 round 3，B 本地改 round 2 → 制造冲突
    h.engine("A");
    h.studyBank(HASH_A, 3);
    await a.sync();
    h.tick();
    h.save("A");

    h.engine("B");
    h.studyBank(HASH_A, 2);
    const first = await b.sync();
    expect(first.conflicts).toEqual([HASH_A]);

    // 点击「保留云端」时刚好断网失败
    const originalFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }) as typeof globalThis.fetch,
    );
    try {
      await b.keepRemote();
      expect(b.status.phase).toBe("offline");
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }

    // 用户离线期间继续推进到 round 5，恢复联网后再次同步：
    // 绝不能沿用上次失败的「保留云端」静默擦掉 round 5，必须重新报冲突
    h.studyBank(HASH_A, 5);
    const afterReconnect = await b.sync();
    expect(afterReconnect.conflicts).toEqual([HASH_A]);
    expect(
      JSON.parse(localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}"),
    ).toMatchObject({ currentRound: 5 });
  });

  test("远程同步覆盖本地前自动留一份同步前备份，且纯上传不会冲掉这份备份", async () => {
    const { getPreSyncBackupMeta, restorePreSyncBackup } =
      await import("@/features/sync/localBackup");

    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "题库一", "first");
    h.studyBank(HASH_A, 2);
    await a.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    h.freshDevice("B");
    const b = h.open("B", { gistId });
    await b.sync();
    h.tick();
    h.save("B");

    // B 推进到 round 5 并上传
    h.engine("B");
    h.studyBank(HASH_A, 5);
    await b.sync();
    h.save("B");

    // A 同步：云端覆盖本地前，应自动保存 A 同步前（round 2）的备份
    h.engine("A");
    const pulled = await a.sync();
    expect(pulled.pulled).toBe(1);
    expect(
      JSON.parse(localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}"),
    ).toMatchObject({ currentRound: 5 });

    const backupMeta = await getPreSyncBackupMeta();
    expect(backupMeta?.bankCount).toBe(1);

    // 之后 A 本地继续推进并纯上传：不应覆盖上次远程同步前保留的备份
    h.studyBank(HASH_A, 7);
    const pushed = await a.sync();
    expect(pushed.pushed).toBe(1);
    expect((await getPreSyncBackupMeta())?.savedAt).toBe(backupMeta?.savedAt);

    // 一键恢复同步前备份 → 回到 round 2
    const restored = await restorePreSyncBackup();
    expect(restored?.totalBanks).toBe(1);
    expect(
      JSON.parse(localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}"),
    ).toMatchObject({ currentRound: 2 });
  });

  test("单设备竞态：GET /gists 飞行期间继续答题，本轮直接上传，下轮绝不误判为云端更新", async () => {
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "云开计基概念", "CPU 组成");
    h.studyBank(HASH_A, 1);
    await a.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    const leave = activeWork.enter(HASH_A);
    activeWork.setBusy(HASH_A, true);

    const originalFetch = globalThis.fetch;
    let injected = false;
    let sawNoStore = false;
    vi.stubGlobal("fetch", (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      if (init?.cache === "no-store") sawNoStore = true;
      const method = (init?.method ?? "GET").toUpperCase();
      const res = await originalFetch(input, init);
      // 模拟 4G 网络下 GET /gists/{id} 飞行期间用户答了新题（round 1 → round 2）
      if (!injected && method === "GET") {
        injected = true;
        h.studyBank(HASH_A, 2);
      }
      return res;
    }) as typeof globalThis.fetch);

    try {
      const r1 = await a.sync();
      expect(sawNoStore).toBe(true);
      expect(injected).toBe(true);
      expect(r1.pushed).toBe(1);
      expect(r1.pulled).toBe(0);
      expect(a.prompt).toBeNull();

      // 下一轮同步：两边一致，绝不弹出「云端存在更新内容」
      const r2 = await a.sync();
      expect(r2.pushed).toBe(0);
      expect(r2.pulled).toBe(0);
      expect(r2.awaiting).toEqual([]);
      expect(a.prompt).toBeNull();

      const cloud = await h.cloudShard(gistId, HASH_A);
      expect(cloud?.banks[HASH_A]?.state).toMatchObject({ currentRound: 2 });
    } finally {
      vi.stubGlobal("fetch", originalFetch);
      leave();
    }
  });

  test("单设备竞态：PATCH 上传飞行期间继续答题，基准只记已上传版本，下轮继续上传而不误判下载", async () => {
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "云开计基概念", "CPU 组成");
    h.studyBank(HASH_A, 1);
    await a.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    // 推进到 round 2 准备上传
    h.studyBank(HASH_A, 2);

    const leave = activeWork.enter(HASH_A);
    activeWork.setBusy(HASH_A, true);

    const originalFetch = globalThis.fetch;
    let injectedDuringPatch = false;
    vi.stubGlobal("fetch", (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const method = (init?.method ?? "GET").toUpperCase();
      // 模拟 PATCH 飞行期间用户又推进到 round 3
      if (!injectedDuringPatch && method === "PATCH") {
        injectedDuringPatch = true;
        h.studyBank(HASH_A, 3);
      }
      return await originalFetch(input, init);
    }) as typeof globalThis.fetch);

    try {
      const r1 = await a.sync();
      expect(injectedDuringPatch).toBe(true);
      expect(r1.pushed).toBe(1);
      expect(a.prompt).toBeNull();
      // round 3 尚未上传：基准仍应记录已上传的 round 2，pendingChanges 保持为 true
      expect(a.pendingChanges).toBe(true);
      const rowAfterR1 = loadSyncMeta().rows[bankRowKey(HASH_A)];
      expect(
        (rowAfterR1?.snapshot as { state?: { currentRound?: number } })?.state
          ?.currentRound,
      ).toBe(2);

      // 下一轮同步：应判为 upload 上传 round 3，绝不误判为 download 弹窗
      const r2 = await a.sync();
      expect(r2.pushed).toBe(1);
      expect(r2.pulled).toBe(0);
      expect(r2.awaiting).toEqual([]);
      expect(a.prompt).toBeNull();
      expect(a.pendingChanges).toBe(false);

      const cloud = await h.cloudShard(gistId, HASH_A);
      expect(cloud?.banks[HASH_A]?.state).toMatchObject({ currentRound: 3 });
    } finally {
      vi.stubGlobal("fetch", originalFetch);
      leave();
    }
  });

  test("同步在途时关闭总开关：旧请求返回后立即作废，不写本地也不把状态改回 idle", async () => {
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "云开计基概念", "旧题");
    await a.sync();
    const gistId = h.store("A").value.gistId;
    h.tick();
    h.save("A");

    // B 端推一个新题库到云端
    h.freshDevice("B");
    const b = h.open("B", { gistId });
    await b.sync();
    h.seedBank(HASH_B, "云端新题库", "新题");
    await b.sync();
    h.save("B");

    // 切回 A，在 GET /gists/{id} 飞行期间关闭云同步总开关
    h.use("A");
    const originalFetch = globalThis.fetch;
    let disabledDuringGet = false;
    vi.stubGlobal("fetch", (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const method = (init?.method ?? "GET").toUpperCase();
      const res = await originalFetch(input, init);
      if (!disabledDuringGet && method === "GET") {
        disabledDuringGet = true;
        h.store("A").update({ enabled: false });
      }
      return res;
    }) as typeof globalThis.fetch);

    try {
      await a.sync();
      expect(disabledDuringGet).toBe(true);
      expect(a.status.phase).toBe("disabled");
      // 云端新增的 HASH_B 不该被写进已关闭同步的本地
      expect(localStorage.getItem(`quiz_app_questions_${HASH_B}`)).toBeNull();
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });

  // ── 回归护栏（原子 PATCH / 回滚 / 跨标签页 / 签名 / 自检保护 / 删除 mtime / 手动续跑）──

  test("删除远端空分片与上传 _general.json 合并为单次原子 PATCH", async () => {
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "题库一", "q1");
    await a.sync();
    const gistId = h.store("A").value.gistId;

    // 删掉本地唯一题库 → 需要删除分片文件并更新 _general.json
    localStorage.removeItem(`quiz_app_questions_${HASH_A}`);
    localStorage.removeItem(`quiz_app_state_${HASH_A}`);
    localStorage.setItem(
      "quiz_app_general",
      JSON.stringify({
        activeBank: null,
        defaultSettings: {},
        library: [],
        globalSettings: {},
      }),
    );

    const beforeCount = h.fake.detailedRequests.length;
    await a.sync();

    const patchReqs = h.fake.detailedRequests
      .slice(beforeCount)
      .filter((req) => req.method === "PATCH");
    expect(patchReqs).toHaveLength(1);
    const files = patchReqs[0].files as Record<string, unknown>;
    expect(files[GIST_GENERAL_FILE]).toBeTruthy();
    expect(files[shardFileName(shardIndexOf(HASH_A))]).toBeNull();
    expect(
      h.fake.filesOf(gistId)[shardFileName(shardIndexOf(HASH_A))],
    ).toBeUndefined();
  });

  test("跨标签页协调：收到 storage 事件后自动重读 gistId，不重复新建 Gist", async () => {
    h.freshDevice("A");
    const a = h.open("A");
    a.init();
    try {
      h.seedBank(HASH_A, "题库一", "q1");
      await a.sync();
      const gistId = h.store("A").value.gistId;
      expect(gistId).toBeTruthy();

      // 模拟另一个标签页（内存里 gistId 为空）监听到 storage 事件
      h.store("A").value = { ...h.store("A").value, gistId: "" };
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "quiz_app_sync_config",
          newValue: localStorage.getItem("quiz_app_sync_config"),
        }),
      );
      expect(h.store("A").value.gistId).toBe(gistId);
    } finally {
      a.dispose();
    }
  });

  test("跨标签页锁：navigator.locks 串行化并重读另一标签页写入的 gistId", async () => {
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "题库一", "q1");
    await a.sync();
    const gistId = h.store("A").value.gistId;

    // 内存中 gistId 仍为空，但盘上已被另一标签页写入 gistId
    h.store("A").value = { ...h.store("A").value, gistId: "" };
    const lockRequest = vi.fn(
      async (_name: string, cb: () => Promise<unknown>) => cb(),
    );
    const prevLocks = (navigator as unknown as { locks?: unknown }).locks;
    Object.defineProperty(navigator, "locks", {
      value: { request: lockRequest },
      configurable: true,
    });
    try {
      const beforePosts = h.fake.requests.filter((r) =>
        r.startsWith("POST"),
      ).length;
      await a.sync();
      const afterPosts = h.fake.requests.filter((r) =>
        r.startsWith("POST"),
      ).length;
      expect(lockRequest).toHaveBeenCalledTimes(1);
      expect(afterPosts).toBe(beforePosts); // 绝不重复 POST /gists
      expect(h.store("A").value.gistId).toBe(gistId);
    } finally {
      Object.defineProperty(navigator, "locks", {
        value: prevLocks,
        configurable: true,
      });
    }
  });

  test("dismissedWrites 按签名匹配：点「稍后」后云端推新版时重新弹窗", async () => {
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "题库一", "v1");
    await a.sync();
    const gistId = h.store("A").value.gistId;
    h.save("A");

    h.freshDevice("B");
    const b = h.open("B", { gistId });
    await b.sync();
    h.studyBank(HASH_A, 2);
    await b.sync();
    h.save("B");

    // A 正在做题 → 收到 replace 弹窗 → 点「稍后」
    h.use("A");
    const leave = activeWork.enter(HASH_A);
    activeWork.setBusy(HASH_A, true);
    try {
      await a.sync();
      expect(a.prompt?.kind).toBe("remote-write");
      a.dismissPrompt();
      expect(a.prompt).toBeNull();

      // 同版本再同步 → 保持静默 awaiting
      await a.sync();
      expect(a.prompt).toBeNull();
      expect(a.status.phase).toBe("awaiting");

      // B 端推更新版本（round 3）→ 签名变化，A 必须重新弹窗
      h.save("A");
      h.use("B");
      h.studyBank(HASH_A, 3);
      await b.sync();
      h.save("B");

      h.use("A");
      await a.sync();
      expect(a.prompt?.kind).toBe("remote-write");
      if (a.prompt?.kind === "remote-write") {
        expect(a.prompt.operation).toBe("replace");
      }
    } finally {
      leave();
    }
  });

  test("testConnection() 在 conflict 状态下不覆盖 phase 与 conflicts", async () => {
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "题库一", "v1");
    await a.sync();
    const gistId = h.store("A").value.gistId;
    h.save("A");

    // B 端改题并推
    h.freshDevice("B");
    const b = h.open("B", { gistId });
    await b.sync();
    h.editBank(HASH_A, "题库一", "B改题");
    await b.sync();
    h.save("B");

    // A 端改题 → 触发 conflict
    h.use("A");
    h.editBank(HASH_A, "题库一", "A改题");
    await a.sync();
    expect(a.status.phase).toBe("conflict");
    expect(a.status.conflicts).toHaveLength(1);

    // 连接自检后，conflict 与 conflicts 列表必须保持完好
    const probe = await a.testConnection();
    expect(probe.ok).toBe(true);
    expect(a.status.phase).toBe("conflict");
    expect(a.status.conflicts).toHaveLength(1);
  });

  test("纯 removeItem 删除进度键后，schedulePush 仍能识别 mtime 并排上防抖上传", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    h.freshDevice("A");
    const a = h.open("A", { autoSync: false });
    a.init();
    try {
      h.seedBank(HASH_A, "题库一", "q1");
      h.studyBank(HASH_A, 2);
      await a.sync();
      h.store("A").update({ autoSync: true });

      // 仅调用 removeItem 删除进度键（不触发其他 setItem）
      localStorage.removeItem(`quiz_app_state_${HASH_A}`);
      expect(a.pendingChanges).toBe(true);

      const beforePatch = h.fake.requests.filter((r) =>
        r.startsWith("PATCH"),
      ).length;
      await vi.advanceTimersByTimeAsync(21_000);
      await vi.waitFor(() => {
        const afterPatch = h.fake.requests.filter((r) =>
          r.startsWith("PATCH"),
        ).length;
        expect(afterPatch).toBeGreaterThan(beforePatch);
      });
    } finally {
      a.dispose();
      vi.useRealTimers();
    }
  });

  test("autoSync 关闭时：同步在途期间修改数据并手动调用 sync() 会自动补跑一轮上传新改动", async () => {
    h.freshDevice("A");
    const a = h.open("A", { autoSync: false });
    h.seedBank(HASH_A, "题库一", "q1");
    await a.sync();
    const gistId = h.store("A").value.gistId;

    // 第一次修改 round 2 并开始手动同步；在 PATCH 飞行期间写入 round 3 并再次手动调用 sync()
    h.studyBank(HASH_A, 2);
    const originalFetch = globalThis.fetch;
    let secondCall: Promise<unknown> | null = null;
    let injected = false;
    vi.stubGlobal("fetch", (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (!injected && method === "PATCH") {
        injected = true;
        h.studyBank(HASH_A, 3);
        secondCall = a.sync();
      }
      return await originalFetch(input, init);
    }) as typeof globalThis.fetch);

    try {
      await a.sync();
      expect(injected).toBe(true);
      expect(secondCall).not.toBeNull();
      await secondCall;

      const cloud = await h.cloudShard(gistId, HASH_A);
      expect(cloud?.banks[HASH_A]?.state).toMatchObject({ currentRound: 3 });
      expect(a.pendingChanges).toBe(false);
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });
});

// 让类型检查知道 SyncEngine 被用到了（同时钉住导出形状）
export type _Engine = SyncEngine;
