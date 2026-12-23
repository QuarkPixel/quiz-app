// @vitest-environment node
/**
 * 「两台设备都做过同一份题库」不再报冲突，进度按卡合并。
 *
 * 线上反馈：同一个题库在手机和电脑上都做过，同步时反复弹「同步冲突」，
 * 而面板上两个时间只差一分钟（用户怀疑是时钟偏差）。其实时钟不参与判定
 * （本地比的是本机 mtime 与基准，云端比的是内容哈希）——真正的原因是判据把
 * **进度**和**内容**混在一个哈希里：两边都答过题，在判定里和「两边把题目改得
 * 不一样了」长得一模一样。而裁决是整库二选一，怎么选都要丢掉一边的进度。
 *
 * 现在：题目一样 → 按卡合并（各取更靠前的那一份）；题目真的分叉了才问用户。
 * 这个文件就是这两条规矩的护栏。
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";

import { SyncHarness } from "./helpers/syncSupport";
import { loadSyncMeta } from "@/features/sync/storage";
import { bankRowKey, shardFileName, shardIndexOf } from "@/features/sync/types";
import { decodePayload, encodePayload } from "@/features/sync/payload";
import {
  mergeProgressMap,
  planProgressMerge,
  sameProgress,
} from "@/features/sync/progressMerge";
import {
  advanceReview,
  fuzzyReview,
  isDue,
  resetReview,
  studyDay,
} from "@/features/memory/algorithm";

const HASH_A = "aaaabbbbccccdddd";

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

/** A、B 两台设备，同一串令牌、同一条 Gist，都已经拉过题库一。 */
async function twoDevices(): Promise<{ gistId: string }> {
  h.freshDevice("A");
  const a = h.open("A");
  h.seedBank(HASH_A, "题库一", "第一版");
  h.setActive(HASH_A);
  await a.sync();
  const gistId = h.store("A").value.gistId;
  h.save("A");

  h.freshDevice("B");
  const b = h.open("B", { gistId });
  await b.sync();
  h.save("B");
  return { gistId };
}

/** 直接改某台设备的进度文件（模拟答题落盘）。只覆盖点名的字段。 */
function study(
  hash: string,
  patch: { currentRound?: number; progress?: Record<string, unknown> },
): void {
  const raw = JSON.parse(localStorage.getItem(`quiz_app_state_${hash}`) ?? "{}");
  const memory = raw.memory ?? { progress: {}, settings: {} };
  localStorage.setItem(
    `quiz_app_state_${hash}`,
    JSON.stringify({
      ...raw,
      ...(patch.currentRound === undefined ? {} : { currentRound: patch.currentRound }),
      memory: {
        ...memory,
        ...(patch.progress === undefined
          ? {}
          : { progress: { ...(memory.progress ?? {}), ...patch.progress } }),
      },
    }),
  );
  h.tick();
}

describe("两台设备都做过同一份题库", () => {
  test("各答各的题 → 不冲突，两边进度都在（云端拿到合并后的结果）", async () => {
    const { gistId } = await twoDevices();

    // A：做了 q1，答错一次
    h.engine("A");
    study(HASH_A, {
      currentRound: 5,
      progress: {
        q1: { state: "reviewing", level: 2, streak: 0, nextDue: 0, lapses: 1 },
      },
    });
    await h.on("A", (engine) => engine.sync());

    // B：做了 q2，还在学习
    h.engine("B");
    study(HASH_A, {
      currentRound: 9,
      progress: {
        q2: { state: "learning", level: 0, streak: 1, nextDue: 0, lapses: 0 },
      },
    });
    const outcome = await h.on("B", (engine) => engine.sync());

    expect(outcome.conflicts, "都做过同一份题库不该报冲突").toEqual([]);
    expect(outcome.progressMerged, "报一句「合并进度」").toBe(1);

    // 云端 = 两边进度的并集
    const cloud = (await h.cloudShard(gistId, HASH_A))?.banks[HASH_A]?.state as {
      currentRound: number;
      memory: { progress: Record<string, unknown> };
    };
    expect(Object.keys(cloud.memory.progress).sort()).toEqual(["q1", "q2"]);
    expect(cloud.currentRound, "轮次取更大的那个").toBe(9);

    // A 再同步一次：拿到合并后的结果，既不冲突也不丢自己的进度
    h.engine("A");
    const aAgain = await h.on("A", (engine) => engine.sync());
    expect(aAgain.conflicts).toEqual([]);
    const localA = JSON.parse(
      localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}",
    ) as { memory: { progress: Record<string, unknown> } };
    expect(Object.keys(localA.memory.progress).sort()).toEqual(["q1", "q2"]);
  });

  test("同一张卡两边都答过 → 不冲突，取**改得更晚**的那一份", async () => {
    await twoDevices();

    // A 把 q1 推到「复习中第 3 级」（早一些改动）
    h.engine("A");
    study(HASH_A, {
      currentRound: 3,
      progress: {
        q1: { state: "reviewing", level: 3, streak: 0, nextDue: 111, lapses: 0, rev: 1000 },
      },
    });
    await h.on("A", (engine) => engine.sync());

    // B 把 q1 答「忘记」了（归零到第 1 级、lapses 涨到 2）——**更晚**的改动
    h.engine("B");
    study(HASH_A, {
      currentRound: 7,
      progress: {
        q1: { state: "reviewing", level: 1, streak: 0, nextDue: 222, lapses: 2, rev: 2000 },
      },
    });
    const outcome = await h.on("B", (engine) => engine.sync());

    expect(outcome.conflicts).toEqual([]);
    h.engine("B");
    const merged = JSON.parse(
      localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}",
    ) as { memory: { progress: Record<string, { level: number; lapses: number }> } };
    // 判据是**修订戳**，不是档位高低：B 那次「忘记」是真实发生过的、也更晚，
    // 取 A 的第 3 级等于把用户刚做的操作丢掉（老实现就是那样）。
    expect(merged.memory.progress.q1.level, "听改得更晚的那一份").toBe(1);
    expect(Object.keys(merged.memory.progress), "同一张卡不会变成两条").toEqual(["q1"]);
    expect(merged.memory.progress.q1.lapses, "累计答错次数取大，不丢").toBe(2);
  });

  test("同一张卡两边都答过 → 反方向：A 更晚，就听 A 的（换设备也一样）", async () => {
    await twoDevices();

    h.engine("A");
    study(HASH_A, {
      currentRound: 3,
      progress: {
        q1: { state: "reviewing", level: 3, streak: 0, nextDue: 111, lapses: 0, rev: 5000 },
      },
    });
    await h.on("A", (engine) => engine.sync());

    h.engine("B");
    study(HASH_A, {
      currentRound: 7,
      progress: {
        q1: { state: "reviewing", level: 1, streak: 0, nextDue: 222, lapses: 2, rev: 4000 },
      },
    });
    await h.on("B", (engine) => engine.sync());

    h.engine("B");
    const merged = JSON.parse(
      localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}",
    ) as { memory: { progress: Record<string, { level: number; lapses: number }> } };
    expect(merged.memory.progress.q1.level, "A 的戳更新，听 A 的").toBe(3);
    expect(merged.memory.progress.q1.lapses).toBe(2);
  });

  test("题目真的分叉了 → 照样报冲突，等用户裁决", async () => {
    const { gistId } = await twoDevices();

    h.engine("A");
    h.editBank(HASH_A, "题库一", "A 改过的题干");
    await h.on("A", (engine) => engine.sync());

    h.engine("B");
    h.editBank(HASH_A, "题库一", "B 改过的题干");
    const outcome = await h.on("B", (engine) => engine.sync());

    expect(outcome.conflicts, "题目不同没法自动合，必须让用户选").toEqual([HASH_A]);
    // 谁都没被动过
    expect(
      JSON.stringify((await h.cloudShard(gistId, HASH_A))?.banks[HASH_A]?.questions),
    ).toContain("A 改过的题干");
    expect(localStorage.getItem(`quiz_app_questions_${HASH_A}`)).toContain(
      "B 改过的题干",
    );
  });

  test("只有一边动过进度 → 照常走「上传 / 下载」，不算合并", async () => {
    await twoDevices();

    h.engine("A");
    study(HASH_A, { currentRound: 4 });
    const pushed = await h.on("A", (engine) => engine.sync());
    expect(pushed.progressMerged).toBe(0);
    expect(pushed.conflicts).toEqual([]);

    h.engine("B");
    const pulled = await h.on("B", (engine) => engine.sync());
    expect(pulled.progressMerged).toBe(0);
    expect(
      JSON.parse(localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}")
        .currentRound,
    ).toBe(4);
  });

  test("合并之后基准线跟着更新：下一轮不会又合一次", async () => {
    await twoDevices();

    h.engine("A");
    study(HASH_A, { currentRound: 5 });
    await h.on("A", (engine) => engine.sync());

    h.engine("B");
    study(HASH_A, { currentRound: 9 });
    const outB = await h.on("B", (engine) => engine.sync());
    const row = loadSyncMeta().rows[bankRowKey(HASH_A)];
    expect(row?.snapshot, "基准里带上这一份快照，下一轮才有三方参照").toBeDefined();

    // 再对一次账：两边都动过了、但已经一致 → 什么都不用做
    h.engine("B");
    const again = await h.on("B", (engine) => engine.sync());
    expect(again.progressMerged).toBe(0);
    expect(again.conflicts).toEqual([]);
  });
});

describe("按卡合并的规矩（纯函数）", () => {
  const entry = (patch: Record<string, unknown>) => ({
    state: "learning",
    level: 0,
    streak: 0,
    nextDue: 0,
    lapses: 0,
    ...patch,
  });

  test("只有一边改了 → 听改了的那边（三方比较）", () => {
    const base = { q1: entry({ level: 1 }) };
    const local = { q1: entry({ level: 5 }) };
    const remote = { q1: entry({ level: 1 }) };
    expect(mergeProgressMap(base, local, remote).q1.level).toBe(5);
    expect(mergeProgressMap(base, remote, local).q1.level).toBe(5);
  });

  /**
   * 「听改了的那边」**与档位高低无关**——改过的那边可能是**更低**的一档。
   *
   * 这条是补上面那条的漏：上面那条里「改过的那边」恰好也是档位更高的那边，
   * 于是「按档位挑」和「按谁改过挑」会给出同一个答案，**区分不出来**。
   * 而复习时答「模糊 / 忘记」正是故意往下退的操作，咬人的就是这一格。
   */
  test("改过的那边档位更低 → 仍然听它的（不是挑高的）", () => {
    // 「谁改过」现在由**修订戳**表达（以前靠与基准比对）：改过的那边戳更大。
    // 复习时答「模糊 / 忘记」会故意把档位往下退，那是最需要被尊重的一类改动。
    const base = { q1: entry({ level: 5, rev: 1000 }) };
    const lowered = { q1: entry({ level: 4, rev: 2000 }) };
    expect(
      mergeProgressMap(base, lowered, base).q1.level,
      "只有本地改过，哪怕档位更低也听本地的",
    ).toBe(4);
    expect(
      mergeProgressMap(base, base, lowered).q1.level,
      "只有云端改过，哪怕档位更低也听云端的",
    ).toBe(4);
  });

  test("两边都没戳（老数据）→ 退回按 nextDue / 档位裁决，仍然是确定的", () => {
    const older = { q1: entry({ level: 5, nextDue: 1000 }) };
    const newer = { q1: entry({ level: 4, nextDue: 2000 }) };
    // 没有戳时「复习过的不许被拽回到期」这条兜住：nextDue 大的赢
    expect(mergeProgressMap(older, newer, older).q1.level).toBe(4);
    expect(mergeProgressMap(older, older, newer).q1.level).toBe(4);
    // 两边都看不出先后时退到档位（确定，且两边算出来一样）
    const a = { q1: entry({ level: 5 }) };
    const b = { q1: entry({ level: 2 }) };
    expect(mergeProgressMap(a, a, b).q1.level).toBe(5);
    expect(mergeProgressMap(a, b, a).q1.level).toBe(5);
  });

  test("两边都改了 → 取更靠前的档位（mastered > reviewing > learning）", () => {
    const merged = mergeProgressMap(undefined, undefined, undefined);
    expect(merged).toEqual({});

    const both = mergeProgressMap(
      undefined,
      { q1: entry({ state: "learning", level: 9 }) },
      { q1: entry({ state: "mastered", level: 0 }) },
    );
    expect(both.q1.state, "已经掌握的那张不会被「学习中」覆盖回去").toBe("mastered");
  });

  /**
   * 「已掌握是终态」必须压过「谁改了听谁」。
   *
   * 踩过：`rank()` 里给 mastered 的 MAX_SAFE_INTEGER 只在「两边都改」那条
   * `else` 分支生效；「本地没动、云端动了」会直接取云端那一份，于是
   * 「A 上已掌握、B 上重新学」同步回来会把 A 的掌握状态拖回学习中。
   */
  test("本地已掌握且未改动、云端把它重置了 → 掌握状态不许被拖回去", () => {
    const mastered = entry({ state: "mastered", level: 0 });
    const reset = entry({ state: "learning", level: 0, lapses: 1 });

    const merged = mergeProgressMap({ q1: mastered }, { q1: mastered }, { q1: reset });
    expect(merged.q1.state, "mastered 是终态，不该被云端的 learning 覆盖").toBe(
      "mastered",
    );

    // 镜像：本地动了、云端是 mastered → 也听 mastered
    const mirror = mergeProgressMap(
      { q1: entry({ state: "reviewing", level: 3 }) },
      { q1: entry({ state: "learning", level: 0 }) },
      { q1: mastered },
    );
    expect(mirror.q1.state).toBe("mastered");

    // 两边都已掌握 → 走 rank，仍然是 mastered
    const both = mergeProgressMap({ q1: mastered }, { q1: mastered }, { q1: mastered });
    expect(both.q1.state).toBe("mastered");
    // lapses 仍然取两边最大值（累计答错只涨不落）
    expect(merged.q1.lapses).toBe(1);
  });

  test("两边都不是 mastered → 仍然按「谁改了听谁」走，不会被终态护栏影响", () => {
    const base = { q1: entry({ state: "reviewing", level: 2 }) };
    const local = { q1: entry({ state: "reviewing", level: 6 }) };
    const remote = { q1: entry({ state: "reviewing", level: 2 }) };
    expect(mergeProgressMap(base, local, remote).q1.level).toBe(6);
    expect(mergeProgressMap(base, remote, local).q1.level).toBe(6);
  });

  test("一边删过这张卡 → 留着还在的那份，进度不会凭空消失", () => {
    const merged = mergeProgressMap(
      { q1: entry({ level: 3 }) },
      {},
      { q1: entry({ level: 3 }) },
    );
    expect(merged.q1.level).toBe(3);
  });

  test("没有基准时：各取更靠前的，不猜时间", () => {
    const merged = mergeProgressMap(
      undefined,
      { q1: entry({ level: 2 }), q2: entry({ level: 7 }) },
      { q1: entry({ level: 6 }), q3: entry({ level: 1 }) },
    );
    expect(Object.keys(merged).sort()).toEqual(["q1", "q2", "q3"]);
    expect(merged.q1.level).toBe(6);
    expect(merged.q2.level).toBe(7);
  });
});

describe("这一轮到底要做什么（planProgressMerge）", () => {
  const snap = (state?: unknown) => ({
    mode: "memory",
    name: "题库一",
    questions: [{ id: "q1", type: "memory", question: "题干", answer: "答案" }],
    ...(state === undefined ? {} : { state }),
  });
  const local = snap({
    currentRound: 4,
    memory: {
      progress: { q1: { state: "reviewing", level: 3, streak: 0, nextDue: 0, lapses: 0 } },
    },
  });
  const remote = snap({
    currentRound: 1,
    memory: {
      progress: { q2: { state: "learning", level: 0, streak: 1, nextDue: 0, lapses: 0 } },
    },
  });

  test("云端干脆没有进度 → 本地那份直接推上去（不算合并）", () => {
    // 判成的标签是 `skip`（"本地这份已经够了"），但**照样会上传**——
    // 上传与"要不要合并"是两件事，见 `plan.ts` 末尾那条注释。
    const plan = planProgressMerge({ local, remote: snap() });
    expect(plan.kind).toBe("skip");
  });

  test("两边各答过一些卡 → 合并，两边都不丢", () => {
    const plan = planProgressMerge({ local, remote });
    expect(plan.kind).toBe("merge");
    const progress = (
      plan as { snapshot: { state: { memory: { progress: Record<string, unknown> } } } }
    ).snapshot.state.memory.progress;
    expect(Object.keys(progress).sort()).toEqual(["q1", "q2"]);
  });

  test("云端那份被本地完全包含（本地更靠前）→ 跳过，不白写一次盘", () => {
    // 同一张卡，本地那份更靠前；云端那份给不出任何新东西
    const newer = snap({
      currentRound: 9,
      memory: {
        progress: {
          q2: { state: "reviewing", level: 4, streak: 0, nextDue: 0, lapses: 5 },
        },
      },
    });
    const older = snap({
      currentRound: 1,
      memory: {
        progress: {
          q2: { state: "reviewing", level: 2, streak: 0, nextDue: 0, lapses: 5 },
        },
      },
    });
    expect(planProgressMerge({ local: newer, remote: older }).kind).toBe("skip");
  });

  test("云端有一张卡本地没有 → 要合并（把云端那张捞进来）", () => {
    const plan = planProgressMerge({ local, remote });
    const progress = (
      plan as { snapshot: { state: { memory: { progress: Record<string, unknown> } } } }
    ).snapshot.state.memory.progress;
    expect(plan.kind).toBe("merge");
    expect(progress.q2, "云端那张不能被落下").toBeDefined();
  });
});

/**
 * 「一样」的判据必须**与键序无关**。
 *
 * 本地那份是内存对象、云端那份是解码出来的 JSON 文本，两者键序天然可能不同
 * （`stableHash` 的开头就写着这件事，它为此递归排序键名）。以前这里用
 * `JSON.stringify` 比，于是「其实一模一样」会被判成「变了」——多写一次盘、
 * 多传一次分片，还会报成一次「合并进度」；`pickField` 更严重：本地只是键序不同
 * 却被判成「改过」，落到「两边都改过 → 听本地」那条分支就会**丢掉云端真正的改动**。
 */
describe("键序不影响「一样」的判定", () => {
  test("sameProgress：语义相同、键序不同 → 算一样", () => {
    const a = { state: { memory: { progress: { q1: { state: "reviewing", level: 2 } } } } };
    const b = { state: { memory: { progress: { q1: { level: 2, state: "reviewing" } } } } };
    expect(sameProgress(a, b)).toBe(true);
    expect(sameProgress(b, a)).toBe(true);
  });

  test("sameProgress：真的不一样时仍然是 false", () => {
    const a = { state: { memory: { progress: { q1: { level: 2 } } } } };
    const b = { state: { memory: { progress: { q1: { level: 9 } } } } };
    expect(sameProgress(a, b)).toBe(false);
  });

  test("mergeProgressMap：基准与某一侧只是键序不同 → 结果不该被当成「两边都改了」", () => {
    // base 与 remote 是同一份内容（键序不同），local 才是真改了的那一边
    const base = { q1: { state: "reviewing", level: 3, nextDue: 0, lapses: 0 } };
    const local = { q1: { state: "reviewing", level: 7, nextDue: 0, lapses: 1 } };
    const remote = { q1: { nextDue: 0, lapses: 0, level: 3, state: "reviewing" } };
    const merged = mergeProgressMap(base, local, remote);
    expect(merged.q1.level, "本地那份才是改动过的那一边").toBe(7);
    expect(merged.q1.lapses).toBe(1);
  });

  test("planProgressMerge：合并结果与本地只是键序不同 → 跳过，不白写一次盘", () => {
    // 同一张卡、同一档位，只是两侧的键序不同
    const local = {
      mode: "memory",
      name: "题库一",
      questions: [{ id: "q1", type: "memory", question: "题干", answer: "答案" }],
      state: {
        memory: {
          progress: { q1: { state: "reviewing", level: 4, streak: 0, nextDue: 0, lapses: 2 } },
        },
      },
    };
    const remote = {
      mode: "memory",
      name: "题库一",
      questions: [{ id: "q1", type: "memory", question: "题干", answer: "答案" }],
      state: {
        memory: {
          progress: { q1: { lapses: 2, nextDue: 0, streak: 0, level: 4, state: "reviewing" } },
        },
      },
    };
    expect(planProgressMerge({ local, remote }).kind).toBe("skip");
  });
});

/**
 * 「刚复习完的卡，同步之后不能又变成待复习」。
 *
 * 线上反馈：**始终有一道题目待复习**。点进去复习完、刷新一切正常，
 * 但同步成功之后再刷新，那道题又回来了——每同步一次复发一次。
 *
 * 根因在 `mergeProgressMap` 的选择顺序：复习时答「模糊 / 忘记」是**故意把
 * 档位往下退**（退一级 / 归零），同时把 `nextDue` 推到将来；如果合并时按
 * **档位高低**挑赢家，云端那份「还没动过的旧高档位」就会赢，**连同它旧的
 * `nextDue`（今天）一起被拿回来**，于是那张卡立刻又到期。
 *
 * 三方比较的规矩是「改过的那边说了算」，与档位高低无关——这一组用例就是钉它。
 * 注意「往下退」这个方向：只测「往上进」的话，两种挑法答案相同，测不出来。
 */
describe("复习完的卡不能在同步后又变回待复习", () => {
  const at = (patch: Record<string, unknown>) => ({
    state: "reviewing",
    level: 5,
    streak: 0,
    nextDue: 0,
    lapses: 0,
    ...patch,
  });

  /**
   * 云端的基准：第 5 级、今天到期。
   *
   * **必须在用例体内造**：`SyncHarness.start()` 把 `Date.now` 换成了它自己的钟
   * （`tests/syncSupport.ts`），在 describe 作用域里算出来的是真实时间，
   * 两边会差好几年，夹具自己就不自洽了。
   */
  const beforeToday = () => at({ nextDue: studyDay(Date.now()) });

  test("本地答「模糊」（难度上调 + 推到将来）→ 合并后不该被云端退回今天", () => {
    const before = beforeToday();
    const local = fuzzyReview(before, Date.now());
    expect(local.nextDue, "模糊后应推到将来").toBeGreaterThan(before.nextDue);
    const merged = mergeProgressMap(
      { q1: before },
      { q1: local },
      { q1: before },
    ).q1;
    expect(merged.nextDue).toBe(local.nextDue);
    expect(isDue(merged, Date.now()), "刚复习完的卡不该又到期").toBe(false);
  });

  test("本地答「忘记」（重置 + 推到将来）→ 合并后不该被云端退回今天", () => {
    const before = beforeToday();
    const local = resetReview(before, Date.now());
    expect(local.level, "忘记就是打回第 1 级").toBe(1);
    const merged = mergeProgressMap(
      { q1: before },
      { q1: local },
      { q1: before },
    ).q1;
    expect(merged.level).toBe(1);
    expect(isDue(merged, Date.now())).toBe(false);
  });

  test("镜像：只有云端复习过（本地没动）→ 同样不该留着本地那份旧的到期时间", () => {
    const before = beforeToday();
    const remote = fuzzyReview(before, Date.now());
    const merged = mergeProgressMap(
      { q1: before },
      { q1: before },
      { q1: remote },
    ).q1;
    expect(merged.nextDue).toBe(remote.nextDue);
    expect(isDue(merged, Date.now())).toBe(false);
  });

  /**
   * 端到端：**「知道」这条路径**。
   *
   * 答「知道」是把档位往上推（level 5 → 6），所以按档位挑也不会挑错——
   * 它单独钉住的是**另一个**毛病：本地这次改动压根没被传上去。
   * `buildSyncPlan` 曾把 `merge.kind === "skip"`（云端没有本地没见过的卡）
   * 当成「这一轮不用做」，把 `push` 降级成 `skip`，于是这次改动留在本地，
   * 而基准线照常刷新 → 下一轮判成 pull → 云端旧进度反手覆盖回来。
   */
  test("端到端：答「知道」复习完 → 同步 → 再同步，那道卡不再到期", async () => {
    const { gistId } = await twoDevices();
    const now = Date.now();
    const due = { state: "reviewing", level: 5, streak: 0, nextDue: studyDay(now), lapses: 0 };
    const reviewed = advanceReview(due, 90, now);
    expect(reviewed.level, "答对推进一级").toBe(6);

    h.engine("A");
    study(HASH_A, { currentRound: 2, progress: { q1: due, q2: due } });
    await h.on("A", (engine) => engine.sync());
    await h.on("B", (engine) => engine.sync());

    // A 复习了 q1
    h.engine("A");
    study(HASH_A, { currentRound: 3, progress: { q1: reviewed, q2: due } });
    const up = await h.on("A", (engine) => engine.sync());
    expect(up.pushed, "本地改过就得传上去（别被降级成 skip 丢掉）").toBe(1);

    // 再同步一次：那道卡不该被云端那份旧的拽回来
    h.engine("A");
    await h.on("A", (engine) => engine.sync());

    const state = JSON.parse(
      localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}",
    ) as { memory: { progress: Record<string, { level: number; nextDue: number }> } };
    expect(state.memory.progress.q1.level).toBe(6);
    expect(isDue(state.memory.progress.q1 as never, Date.now())).toBe(false);

    const cloud = (await h.cloudShard(gistId, HASH_A))?.banks[HASH_A]?.state as {
      memory: { progress: Record<string, { level: number }> };
    };
    expect(cloud.memory.progress.q1.level, "云端也得是这一份").toBe(6);
  });

  /**
   * 端到端：「模糊」这条路径（档位往下退）。
   *
   * 这条要**两个修复都对**才过：既不能被降级成 skip（传不上去），
   * 也不能在合并时按档位挑（挑中云端那份旧的高档位）。
   */
  test("端到端：答「模糊」复习完 → 同步 → 再同步，那道卡不再到期", async () => {
    const { gistId } = await twoDevices();
    const now = Date.now();
    const due = { state: "reviewing", level: 5, streak: 0, nextDue: studyDay(now), lapses: 0 };
    const reviewed = fuzzyReview(due, now);

    h.engine("A");
    study(HASH_A, { currentRound: 2, progress: { q1: due, q2: due } });
    await h.on("A", (engine) => engine.sync());
    await h.on("B", (engine) => engine.sync());

    h.engine("A");
    study(HASH_A, { currentRound: 3, progress: { q1: reviewed, q2: due } });
    await h.on("A", (engine) => engine.sync());

    h.engine("A");
    await h.on("A", (engine) => engine.sync());

    const state = JSON.parse(
      localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}",
    ) as { memory: { progress: Record<string, { level: number; nextDue: number }> } };
    const q1 = state.memory.progress.q1;
    expect(q1.nextDue, "复习过的卡不该被云端那份旧到期时间覆盖").toBe(reviewed.nextDue);
    expect(isDue(q1 as never, Date.now()), "同步之后它不该又变成待复习").toBe(false);

    const cloud = (await h.cloudShard(gistId, HASH_A))?.banks[HASH_A]?.state as {
      memory: { progress: Record<string, { nextDue: number }> };
    };
    expect(cloud.memory.progress.q1.nextDue).toBe(reviewed.nextDue);
  });
});

/**
 * 端到端复现线上那个「换个设备就不能用」的场景。
 *
 * A 上次同步过（云端是 A 的一份，那两张卡在第 5 级、今天到期）；B 上次同步更早，
 * 本地还是第 3 级。用户在 B 上把两张都复习了，然后同步 —— 结果又变回「2 道待复习」。
 *
 * 根因是合并按档位挑赢家：云端第 5 级更高，于是连它那条**过期的 `nextDue`（今天）**
 * 一起被拿回来。现在按修订戳（B 那次复习更晚）取整条，`level` 与 `nextDue` 同源。
 */
describe("端到端：A 同步过之后，B 复习完再同步", () => {
  const dueAt = (level: number, nextDue: number, rev: number) => ({
    state: "reviewing",
    level,
    streak: 0,
    nextDue,
    lapses: 0,
    rev,
  });

  test("B 的复习成果不该被云端那份「更高档位但今天到期」覆盖", async () => {
    const now = Date.now();
    const today = studyDay(now);
    const aLevel3 = dueAt(3, today, 1000);
    const aLevel5 = dueAt(5, today, 2000);
    // B 复习过之后：推进稳定性、推到将来，而且**戳更新**
    const bReviewed = (() => {
      const next = advanceReview(aLevel3 as never, 90, now);
      return { ...next, rev: 3000 };
    })();

    // A 建库，两台设备都先看到「第 3 级、今天到期」
    h.freshDevice("A");
    const a = h.open("A");
    h.seedBank(HASH_A, "题库一", "第一版");
    h.setActive(HASH_A);
    await a.sync();
    const gistId = h.store("A").value.gistId;
    h.save("A");

    h.engine("A");
    study(HASH_A, { currentRound: 1, progress: { q1: aLevel3, q2: aLevel3 } });
    await h.on("A", (engine) => engine.sync());

    h.freshDevice("B");
    h.open("B", { gistId });
    await h.on("B", (engine) => engine.sync());
    h.save("B");

    // A 后来把那两张推到第 5 级（还没到复习日 → 仍然「今天到期」）并同步
    h.engine("A");
    study(HASH_A, { currentRound: 2, progress: { q1: aLevel5, q2: aLevel5 } });
    await h.on("A", (engine) => engine.sync());

    // 轮到 B：它本地还是第 3 级，看到 2 道待复习；用户把两张都复习了
    h.engine("B");
    study(HASH_A, { currentRound: 3, progress: { q1: bReviewed, q2: bReviewed } });

    // 同步（用户说自动 / 手动都一样）
    const outcome = await h.on("B", (engine) => engine.sync());
    expect(outcome.conflicts).toEqual([]);

    h.engine("B");
    const state = JSON.parse(
      localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}",
    ) as { memory: { progress: Record<string, { level: number; nextDue: number }> } };
    const stillDue = Object.values(state.memory.progress).filter((item) =>
      isDue(item as never, now),
    );
    expect(stillDue, "B 刚复习完，不该又变回待复习").toEqual([]);
    expect(state.memory.progress.q1!.level, "听 B 那次更晚的改动").toBe(4);

    // 再同步一次也不该被拽回去（老 bug 每同步一次复发一次）
    await h.on("B", (engine) => engine.sync());
    h.engine("B");
    const again = JSON.parse(
      localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}",
    ) as { memory: { progress: Record<string, { level: number }> } };
    expect(again.memory.progress.q1!.level).toBe(4);

    // 云端也得是这一份，否则下次同步还会把它拽回来
    const cloud = (await h.cloudShard(gistId, HASH_A))?.banks[HASH_A]?.state as {
      memory: { progress: Record<string, { level: number }> };
    };
    expect(cloud.memory.progress.q1!.level).toBe(4);
  });
});

/**
 * **纯视图字段（`ui` / `filterType`）不参与同步，也不能被同步擦掉。**
 *
 * 它们是设备自己的事：「我在看什么、面板开没开」。会话与池子已经改成可同步
 * （各有确定的合并规则），这里只剩这三项纯视图状态。
 *
 *   1. 云端那份**不含**这些字段（否则会把 A 的界面状态带到 B 上）；
 *   2. 拉取 / 合并写回本地时**必须保留本机那份**（漏了就是"同步一次，用户的
 *      界面状态凭空消失"）。
 */
describe("设备本地的字段：不传出去，也不被擦掉", () => {
  const LOCAL_ONLY = {
    ui: { progressFocused: true, showPool: true },
    filterType: "single",
  };

  test("云端不含设备本地字段；本机那份在同步后原样还在", async () => {
    const { gistId } = await twoDevices();

    // A：给本机的设备本地字段设上可以辨认的值，同时改一点**会同步**的进度
    h.engine("A");
    const raw = JSON.parse(localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}");
    localStorage.setItem(
      `quiz_app_state_${HASH_A}`,
      JSON.stringify({ ...raw, ...LOCAL_ONLY, currentRound: 42 }),
    );
    h.tick();
    await h.on("A", (engine) => engine.sync());

    // ① 云端不该带上它们
    const cloud = (await h.cloudShard(gistId, HASH_A))?.banks[HASH_A]?.state as Record<
      string,
      unknown
    >;
    for (const field of Object.keys(LOCAL_ONLY)) {
      expect(field in cloud, `${field} 不该被传到云端`).toBe(false);
    }
    expect(cloud.currentRound, "该同步的字段照常传").toBe(42);

    // ② 本机那份原样还在
    h.engine("A");
    const after = JSON.parse(localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}");
    for (const [field, value] of Object.entries(LOCAL_ONLY)) {
      expect(after[field], `${field} 被同步擦掉了`).toEqual(value);
    }
  });

  test("拉取（新设备第一次拿到这个题库）同样不会留下别人的界面状态", async () => {
    const { gistId } = await twoDevices();
    h.engine("A");
    const raw = JSON.parse(localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}");
    // 云端这份必须**真的有进度**（只有设备本地字段 + 空进度时，"没什么可拉的"
    // 判成 skip 才是对的——那样就测不到"拉下来但不带别人的界面状态"这件事）
    localStorage.setItem(
      `quiz_app_state_${HASH_A}`,
      JSON.stringify({
        ...raw,
        ...LOCAL_ONLY,
        memory: {
          progress: {
            q1: { state: "reviewing", level: 2, streak: 0, nextDue: 0, lapses: 0, rev: 10 },
          },
          settings: { graduateLevel: 7, roundTarget: 5, lockRoundPool: false },
        },
      }),
    );
    h.tick();
    await h.on("A", (engine) => engine.sync());

    // B 本地删掉这个题库的进度，重新从云端拉一次
    h.engine("B");
    localStorage.removeItem(`quiz_app_state_${HASH_A}`);
    h.tick();
    const outcome2 = await h.on("B", (engine) => engine.sync());

    h.engine("B");
    const pulled = JSON.parse(localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}");
    for (const field of Object.keys(LOCAL_ONLY)) {
      expect(field in pulled, `B 上不该出现 A 的 ${field}`).toBe(false);
    }
    expect(pulled.memory, "进度本身照常拉下来").toBeDefined();
  });
});

/**
 * **老数据的迁移边界**：这次改动之前推上去的云端快照里**带着**设备本地字段
 * （`activePool` / `filterType` / `ui`…）。升级之后本地收集出来的那份是剥干净的，
 * 于是「本地」与「云端」在结构上不一样了。
 *
 * 这里要钉住的是：这种不一致**能被自愈**，而且自愈过程不能制造假冲突、
 * 也不能卡成"永远待同步"。
 */
describe("迁移：云端还带着老的设备本地字段", () => {
  test("不报冲突、自愈成剥干净的形状，且不再反复上传", async () => {
    const { gistId } = await twoDevices();

    // 手工把云端那份改成「老格式」：带上设备本地字段
    h.engine("A");
    const shard = shardFileName(shardIndexOf(HASH_A));
    const parsed = JSON.parse(
      (await decodePayload(h.cloudFiles(gistId)[shard])) ?? "{}",
    ) as { banks: Record<string, Record<string, unknown>> };
    parsed.banks[HASH_A] = {
      ...parsed.banks[HASH_A],
      state: {
        ...(parsed.banks[HASH_A]?.state as Record<string, unknown>),
        activePool: [{ id: "q1", consecutiveCorrect: 1, hasBeenShown: true }],
        filterType: "single",
        ui: { progressFocused: true, showPool: true },
      },
    };
    h.fake.put(gistId, shard, await encodePayload(parsed));
    h.save("A");

    // A 同步一次：不该报冲突，也不该把云端那些"别人的界面状态"灌进本地
    h.engine("A");
    const first = await h.on("A", (engine) => engine.sync());
    expect(first.conflicts, "结构差异不该被当成内容冲突").toEqual([]);

    const localState = JSON.parse(localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}");
    expect(localState.activePool, "云端那份的会话池子不该被灌进本地").not.toEqual([
      { id: "q1", consecutiveCorrect: 1, hasBeenShown: true },
    ]);

    // 再同步一次：不该卡成"永远待同步"（两边哈希现在是同一个口径）
    h.engine("A");
    const second = await h.on("A", (engine) => engine.sync());
    expect(second.pushed, "两边口径一致之后不该反复上传").toBe(0);
    expect(second.pulled).toBe(0);

    // 下一次**真正的**改动会顺手把云端也洗干净（剥掉老字段）
    h.engine("A");
    study(HASH_A, {
      currentRound: 5,
      progress: { q1: { state: "reviewing", level: 2, streak: 0, nextDue: 0, lapses: 0 } },
    });
    await h.on("A", (engine) => engine.sync());
    const healed = (await h.cloudShard(gistId, HASH_A))?.banks[HASH_A]?.state as Record<
      string,
      unknown
    >;
    expect("activePool" in healed, "上传一次之后云端就被洗干净了").toBe(false);
    expect("filterType" in healed).toBe(false);
    expect("ui" in healed).toBe(false);
  });

  test("记忆会话本地字段（memory.retry / memory.review）不上传、不被擦掉、也不从云端旧快照复活", async () => {
    const { gistId } = await twoDevices();

    // A 写入本机 retry / review 状态并同步：应保留在本机，但不进入云端
    h.engine("A");
    const raw = JSON.parse(localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}");
    localStorage.setItem(
      `quiz_app_state_${HASH_A}`,
      JSON.stringify({
        ...raw,
        memory: {
          ...(raw.memory ?? {}),
          retry: { day: 20000, targets: { q7: 2 } },
          review: { day: 20000, reviewedIds: ["q1", "q2"], total: 6 },
        },
      }),
    );
    h.tick();
    await h.on("A", (engine) => engine.sync());

    h.engine("A");
    const localAfter = JSON.parse(localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}").memory;
    expect(localAfter.retry).toEqual({ day: 20000, targets: { q7: 2 } });
    expect(localAfter.review).toEqual({ day: 20000, reviewedIds: ["q1", "q2"], total: 6 });

    const cloudState = (await h.cloudShard(gistId, HASH_A))?.banks[HASH_A]?.state as {
      memory?: Record<string, unknown>;
    };
    expect(cloudState.memory?.retry, "retry 不应上云").toBeUndefined();
    expect(cloudState.memory?.review, "review 不应上云").toBeUndefined();

    // 本机清空待补 targets 后，即使云端旧快照含历史 retry.targets 也不允许复活
    h.engine("A");
    const cleared = JSON.parse(localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}");
    cleared.memory = { ...(cleared.memory ?? {}), retry: { day: 20000, targets: {} } };
    localStorage.setItem(`quiz_app_state_${HASH_A}`, JSON.stringify(cleared));
    h.tick();
    await h.on("A", (engine) => engine.sync());

    const shard = shardFileName(shardIndexOf(HASH_A));
    const parsed = JSON.parse(
      (await decodePayload(h.cloudFiles(gistId)[shard])) ?? "{}",
    ) as { banks: Record<string, Record<string, unknown>> };
    const bankState = parsed.banks[HASH_A].state as Record<string, unknown>;
    parsed.banks[HASH_A].state = {
      ...bankState,
      memory: {
        ...((bankState.memory as Record<string, unknown>) ?? {}),
        retry: { day: 20000, targets: { q7: 2 } },
      },
    };
    h.fake.put(gistId, shard, await encodePayload(parsed));

    h.engine("A");
    await h.on("A", (engine) => engine.sync());
    h.engine("A");
    const finalMemory = JSON.parse(localStorage.getItem(`quiz_app_state_${HASH_A}`) ?? "{}").memory;
    expect(finalMemory.retry?.targets).toEqual({});
  });
});
