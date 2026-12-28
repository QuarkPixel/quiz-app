// @vitest-environment node
/**
 * 云同步待上传判定与键序无关等价判定单元测试
 * （`src/features/sync/pending.ts` & `src/features/sync/model/same.ts`）。
 */

import { describe, expect, it } from "vitest";
import { hasPendingLocalChanges, sha1Hex } from "@/features/sync/pending";
import { canonicalJson, stableHash } from "@/features/sync/hash";
import { same } from "@/features/sync/model/same";
import {
  bankContentHash,
  bankFullHash,
  bankProgressHash,
  syncableGeneralHash,
  type BankRecord,
  type CollectedState,
} from "@/features/sync/collect";
import {
  bankRowKey,
  shardIndexOf,
  type GeneralSnapshot,
  type SyncMeta,
} from "@/features/sync/types";

function makeGeneral(
  overrides: Partial<GeneralSnapshot> = {},
): GeneralSnapshot {
  return {
    activeBank: null,
    defaultSettings: {},
    library: [],
    globalSettings: {},
    ...overrides,
  };
}

function makeBank(id: string, name = "库一"): BankRecord {
  const snapshot = {
    mode: "memory" as const,
    name,
    questions: [{ id: "q1", type: "memory", question: "q", answer: "a" }],
    state: { currentRound: 1 },
  };
  return {
    bankId: id,
    shard: shardIndexOf(id),
    contentHash: bankContentHash(snapshot),
    progressHash: bankProgressHash(snapshot),
    localAt: 1000,
    snapshot,
  };
}

function makeCleanStateAndMeta(bank: BankRecord): {
  local: CollectedState;
  meta: SyncMeta;
} {
  const general = makeGeneral({
    library: [
      {
        id: bank.bankId,
        name: bank.snapshot.name,
        mode: "memory",
        count: 1,
        addedAt: 1,
      },
    ],
  });
  const local: CollectedState = {
    general,
    generalHash: syncableGeneralHash(general),
    generalLocalAt: 1000,
    generalHasEdits: true,
    banks: new Map([[bank.bankId, bank]]),
  };
  const meta: SyncMeta = {
    lastSyncedAt: 1000,
    bootstrapped: true,
    generalBaseline: makeGeneral({
      library: [
        {
          id: bank.bankId,
          name: bank.snapshot.name,
          mode: "memory",
          count: 1,
          addedAt: 1,
        },
      ],
    }),
    rows: {
      [bankRowKey(bank.bankId)]: {
        remoteHash: bankFullHash(bank.snapshot),
        syncedAt: 1000,
        remoteUpdatedAt: 1000,
        snapshot: { mode: "memory", state: bank.snapshot.state },
      },
    },
    conflicts: {},
  };
  return { local, meta };
}

describe("hasPendingLocalChanges & sha1Hex", () => {
  it("完全匹配基准时返回 false；无基准/改 general/新增/修改/删除题库均返回 true", () => {
    const bank = makeBank("aaaabbbbccccdddd");
    const { local, meta } = makeCleanStateAndMeta(bank);
    expect(hasPendingLocalChanges(meta, local)).toBe(false);

    // 1. 从未同步过（generalBaseline === null）
    expect(
      hasPendingLocalChanges({ ...meta, generalBaseline: null }, local),
    ).toBe(true);

    // 2. general 改动
    const editedGeneral: CollectedState = {
      ...local,
      general: makeGeneral({
        library: [
          {
            id: bank.bankId,
            name: "改名",
            mode: "memory",
            count: 1,
            addedAt: 1,
          },
        ],
      }),
    };
    expect(hasPendingLocalChanges(meta, editedGeneral)).toBe(true);

    // 3. 本地新增题库（meta.rows 里没有）
    const added: CollectedState = {
      ...local,
      banks: new Map([
        [bank.bankId, bank],
        ["eeeeffff00001111", makeBank("eeeeffff00001111", "库二")],
      ]),
    };
    expect(hasPendingLocalChanges(meta, added)).toBe(true);

    // 4. 本地题库内容改动
    const modifiedBank = makeBank(bank.bankId, "库一");
    modifiedBank.snapshot.state = { currentRound: 2 };
    expect(
      hasPendingLocalChanges(meta, {
        ...local,
        banks: new Map([[bank.bankId, modifiedBank]]),
      }),
    ).toBe(true);

    // 5. 本地已删除但 meta.rows 里仍有记录
    expect(hasPendingLocalChanges(meta, { ...local, banks: new Map() })).toBe(
      true,
    );
  });

  it("sha1Hex 产出标准 40 位小写十六进制摘要", async () => {
    expect(await sha1Hex("")).toBe("da39a3ee5e6b4b0d3255bfef95601890afd80709");
    expect(await sha1Hex("abc")).toBe(
      "a9993e364706816aba3e25717850c26c9cd0d89d",
    );
  });
});

describe("same 键序无关深相等", () => {
  it("对象键序不同视为相等，嵌套数组顺序敏感，非有限数与 null 视为等价", () => {
    expect(same({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })).toBe(
      true,
    );
    expect(same([1, 2], [2, 1])).toBe(false);
    expect(same([1, undefined, Number.NaN], [1, null, null])).toBe(true);
    expect(same({ a: 1 }, [1])).toBe(false);
    expect(same(null, 0)).toBe(false);
    expect(same("1", 1)).toBe(false);
  });

  it("对象上值为 undefined 的可选属性与缺省键等价，与 null 不等价，且与 canonicalJson/stableHash 一致", () => {
    const withUndef = { a: 1, b: undefined, nested: { x: 2, y: undefined } };
    const omitted = { a: 1, nested: { x: 2 } };
    const withNull = { a: 1, b: null, nested: { x: 2 } };
    const roundTripped = JSON.parse(JSON.stringify(withUndef));

    expect(same(withUndef, omitted)).toBe(true);
    expect(same(withUndef, roundTripped)).toBe(true);
    expect(same(withUndef, withNull)).toBe(false);
    expect(same(omitted, withNull)).toBe(false);

    expect(canonicalJson(withUndef)).toBe(canonicalJson(omitted));
    expect(canonicalJson(withUndef)).toBe(canonicalJson(roundTripped));
    expect(canonicalJson(withUndef)).not.toBe(canonicalJson(withNull));
    expect(stableHash(withUndef)).toBe(stableHash(roundTripped));
  });
});
