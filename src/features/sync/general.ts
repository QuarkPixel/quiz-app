/**
 * general 配置（题库列表 + 全局设置 + 默认设置）的三方合并。
 *
 * 这里最容易出事的是**新设备的空壳**：刚打开应用时
 * 本地 general 是空的，而它一启动就被重写过（mtime 永远新鲜），只看 mtime 会把它
 * 判成「本地改过」并推上去，于是所有设备的题库列表被清空
 * ——这是线上真实发生过的数据丢失。
 */

import { hasNonEmptySettings, stableHash, type BankRecord } from "./collect";
import { canonicalMax, pickScalar } from "./model/operators";
import { same } from "./model/same";
import type { BankMode } from "@/types";
import type {
  BankAction,
  ConflictResolution,
  GeneralSnapshot,
  LibraryEntry,
  RemoteBank,
} from "./types";

const EMPTY_GENERAL: GeneralSnapshot = {
  activeBank: null,
  defaultSettings: {},
  library: [],
  globalSettings: {},
};

/** 一个题库名 / 模式 / 数量，用来给题库列表补条目。 */
interface BankSummaryInput {
  name: string;
  mode: BankMode;
  count: number;
}

export function summarize(
  actions: readonly BankAction[],
  localBanks: ReadonlyMap<string, BankRecord>,
  remoteBanks: ReadonlyMap<string, RemoteBank>,
): Map<string, BankSummaryInput> {
  const result = new Map<string, BankSummaryInput>();
  for (const action of actions) {
    // 这一轮结束就消失的题库不进列表（本机删的 / 云端删的）
    if (action.kind === "remove-local" || action.kind === "remove-remote") {
      continue;
    }
    const local = localBanks.get(action.bankId);
    const remote = remoteBanks.get(action.bankId);
    const bank =
      action.kind === "download"
        ? (remote?.snapshot ?? local?.snapshot)
        : (local?.snapshot ?? remote?.snapshot);
    if (bank === undefined) continue;
    result.set(action.bankId, {
      name: bank.name,
      mode: bank.mode,
      count: Array.isArray(bank.questions) ? bank.questions.length : 0,
    });
  }
  return result;
}

/**
 * 两份 general 的「设置部分」是不是一样——**不看题库的增删，也不看设备本地字段 `activeBank`**。
 *
 * 比的是：全局设置 / 默认设置，题库列表里**两边都有**的那些条目的
 * 字段（改名、换模式、题数都算），以及这些条目之间的**相对顺序**（拖一下顺序
 * 也是改动，而且是最容易同步不过去的那种）。
 *
 * 只在一边出现的题库条目**不比**：那是「新增 / 删除」，由题库那两项在报；
 * 掺进来就会变成「导入一个题库」也顺带说「设置已更新」。
 */
export function sameSettings(a: GeneralSnapshot, b: GeneralSnapshot): boolean {
  if (
    stableHash([a.defaultSettings, a.globalSettings]) !==
    stableHash([b.defaultSettings, b.globalSettings])
  ) {
    return false;
  }

  const fingerprint = (snapshot: GeneralSnapshot): Map<string, string> => {
    const map = new Map<string, string>();
    for (const entry of snapshot.library) {
      const { id, ...rest } = entry;
      map.set(id, stableHash(rest));
    }
    return map;
  };

  const aMap = fingerprint(a);
  const bMap = fingerprint(b);
  const shared = new Set([...aMap.keys()].filter((id) => bMap.has(id)));
  for (const id of shared) {
    if (aMap.get(id) !== bMap.get(id)) return false;
  }

  const sequence = (snapshot: GeneralSnapshot): string[] =>
    snapshot.library.map((entry) => entry.id).filter((id) => shared.has(id));
  return sameList(sequence(a), sequence(b));
}

/**
 * 合并 `_general.json`。
 *
 * `library` **不是**简单选一边：它得如实反映合并之后的题库集合——两台设备
 * 各自导入的题库都要在列表里出现，被删掉的要消失。名字与顺序这类元数据
 * 才走「哪边改过听哪边」。
 */
export function mergeGeneral(params: {
  local: GeneralSnapshot;
  remote: GeneralSnapshot | null;
  base: GeneralSnapshot | null;
  actions: readonly BankAction[];
  localBanks: ReadonlyMap<string, BankRecord>;
  remoteBanks: ReadonlyMap<string, RemoteBank>;
  localHasEdits: boolean;
  /** 已裁决的冲突：对应题库的 library 条目强制跟用户选择的那一侧走。 */
  resolutions?: ReadonlyMap<string, ConflictResolution>;
}): GeneralSnapshot {
  const {
    local,
    remote,
    base,
    actions,
    localBanks,
    remoteBanks,
    localHasEdits,
    resolutions,
  } = params;

  const remoteGeneral = remote ?? EMPTY_GENERAL;
  const alive = summarize(actions, localBanks, remoteBanks);

  const pick = <K extends "defaultSettings" | "globalSettings">(
    key: K,
  ): GeneralSnapshot[K] => {
    if (base === null) {
      // 没有基准（新设备首次同步）：空设置对象 `{}` 绝不能覆盖云端已有设置
      // （例如新设备仅导入了一个题库导致 `localHasEdits = true`，但并未修改设置）。
      const localNonEmpty = hasNonEmptySettings(local[key]);
      const remoteNonEmpty = hasNonEmptySettings(remoteGeneral[key]);
      if (!localNonEmpty && remoteNonEmpty) {
        return remoteGeneral[key];
      }
      if (localNonEmpty && !remoteNonEmpty) {
        return local[key];
      }
      return (
        localHasEdits ? local[key] : remoteGeneral[key]
      ) as GeneralSnapshot[K];
    }
    return pickScalar(
      base[key],
      local[key],
      remoteGeneral[key],
    ) as GeneralSnapshot[K];
  };

  const library = mergeLibrary({
    local: local.library,
    remote: remoteGeneral.library,
    base: base?.library ?? null,
    alive,
    localHasEdits,
    resolutions,
  });

  // 激活题库：本地那个还在就保留，否则退到云端那个，都没有就置空
  const activeBank =
    local.activeBank !== null && alive.has(local.activeBank)
      ? local.activeBank
      : remoteGeneral.activeBank !== null && alive.has(remoteGeneral.activeBank)
        ? remoteGeneral.activeBank
        : null;

  return {
    activeBank,
    defaultSettings: pick("defaultSettings"),
    library,
    globalSettings: pick("globalSettings"),
  };
}

function mergeLibrary(params: {
  local: readonly LibraryEntry[];
  remote: readonly LibraryEntry[];
  base: readonly LibraryEntry[] | null;
  alive: ReadonlyMap<string, BankSummaryInput>;
  localHasEdits: boolean;
  resolutions?: ReadonlyMap<string, ConflictResolution>;
}): LibraryEntry[] {
  const { local, remote, base, alive, localHasEdits, resolutions } = params;

  const index = (
    entries: readonly LibraryEntry[],
  ): Map<string, LibraryEntry> => {
    const map = new Map<string, LibraryEntry>();
    for (const entry of entries) map.set(entry.id, entry);
    return map;
  };
  const localMap = index(local);
  const remoteMap = index(remote);
  const baseMap = base === null ? null : index(base);

  const chosen = new Map<string, LibraryEntry>();
  for (const [bankId, summary] of alive) {
    const l = localMap.get(bankId);
    const r = remoteMap.get(bankId);
    const resolution = resolutions?.get(bankId);
    if (l && r) {
      if (resolution === "keepLocal") {
        chosen.set(bankId, l);
      } else if (resolution === "keepRemote") {
        chosen.set(bankId, r);
      } else if (baseMap === null) {
        chosen.set(
          bankId,
          same(l, r) ? l : (canonicalMax(l, r) as LibraryEntry),
        );
      } else {
        const b = baseMap.get(bankId);
        chosen.set(bankId, pickScalar(b, l, r) as LibraryEntry);
      }
    } else if (l) {
      chosen.set(bankId, l);
    } else if (r) {
      chosen.set(bankId, r);
    } else {
      chosen.set(bankId, {
        id: bankId,
        name: summary.name,
        mode: summary.mode,
        count: summary.count,
        addedAt: 0,
      });
    }
  }

  // ── 顺序 ──
  //
  // 顺序也要三方合并，不能无脑用本地那份：否则「在 A 上把题库拖到最前面」
  // 永远传不到 B（两边条目内容一模一样，只有数组顺序变了）。
  // 判据是「谁动过既有 `base` 题库的相对顺序」——单纯新增题库不该被误判成重排，
  // 否则一端新增题库、另一端手动重排时，新增侧会与重排侧打成平手并可能覆盖重排。
  const localOrder = orderOf(local, alive);
  const remoteOrder = orderOf(remote, alive);
  const baseOrder = base === null ? null : orderOf(base, alive);

  let order: string[];
  if (baseOrder === null) {
    // 没有基准：保留云端既有顺序；若本机非空壳则本地优先、再按云端顺序接上云端独有题库
    const primary = localHasEdits ? localOrder : remoteOrder;
    const secondary = localHasEdits ? remoteOrder : localOrder;
    order = mergeOrderLists(primary, secondary);
  } else {
    const baseSet = new Set(baseOrder);
    const localBaseOrder = localOrder.filter((id) => baseSet.has(id));
    const remoteBaseOrder = remoteOrder.filter((id) => baseSet.has(id));
    const localReordered = !sameList(localBaseOrder, baseOrder);
    const remoteReordered = !sameList(remoteBaseOrder, baseOrder);

    if (localReordered && !remoteReordered) {
      order = mergeOrderLists(localOrder, remoteOrder);
    } else if (!localReordered && remoteReordered) {
      order = mergeOrderLists(remoteOrder, localOrder);
    } else if (!localReordered && !remoteReordered) {
      // 两边都未重排既有题库：仅单侧有新增时保留该侧排布；两侧均有新增时确定性取大（保证交换律）
      const localHasNew = localOrder.length > localBaseOrder.length;
      const remoteHasNew = remoteOrder.length > remoteBaseOrder.length;
      if (localHasNew && !remoteHasNew) {
        order = mergeOrderLists(localOrder, remoteOrder);
      } else if (!localHasNew && remoteHasNew) {
        order = mergeOrderLists(remoteOrder, localOrder);
      } else if (sameList(localOrder, remoteOrder)) {
        order = [...localOrder];
      } else {
        const winner = canonicalMax(localOrder, remoteOrder) as string[];
        const loser = winner === localOrder ? remoteOrder : localOrder;
        order = mergeOrderLists(winner, loser);
      }
    } else {
      // 两边都重排了既有题库：若重排结果一致则保留，否则用规范化 JSON 确定性取大（保证交换律）
      if (sameList(localOrder, remoteOrder)) {
        order = [...localOrder];
      } else {
        const winner = canonicalMax(localOrder, remoteOrder) as string[];
        const loser = winner === localOrder ? remoteOrder : localOrder;
        order = mergeOrderLists(winner, loser);
      }
    }
  }

  // 顺序里还没提到的（新合成的条目等）接在后面，按 bankId 排
  const seen = new Set(order);
  for (const bankId of [...alive.keys()].sort()) {
    if (seen.has(bankId)) continue;
    seen.add(bankId);
    order.push(bankId);
  }

  return order.map((bankId) => chosen.get(bankId) as LibraryEntry);
}

/** 按 `primary` 的顺序排好，再把 `secondary` 中未出现的条目按其原有相对顺序接在后面。 */
function mergeOrderLists(
  primary: readonly string[],
  secondary: readonly string[],
): string[] {
  const result = [...primary];
  const seen = new Set(result);
  for (const id of secondary) {
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/** 题库列表里「还活着的那些」的顺序，用来判断谁动过排序。 */
function orderOf(
  entries: readonly LibraryEntry[],
  alive: ReadonlyMap<string, BankSummaryInput>,
): string[] {
  const seen = new Set<string>();
  const order: string[] = [];
  for (const entry of entries) {
    if (!alive.has(entry.id) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    order.push(entry.id);
  }
  return order;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}
