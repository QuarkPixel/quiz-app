/**
 * 落到本地 + 记账：把计划的结果写进 localStorage，并维护同步基准线。
 *
 * 从 `engine.svelte.ts` 拆出来——那个文件 1500 多行，编排（调度 / 状态机 / 错误处理）
 * 与这两件事混在一起。这里全是**纯函数或只碰 localStorage 的函数**，不碰响应式状态，
 * 所以可以单独测试与推理。
 *
 * 两组东西：
 *   - **落盘**：`applyRemoteState`（唯一入口，负责保留本机的设备本地字段）、
 *     `writeBankLocally` / `ensureLibraryEntry` / `removeBankLocally`
 *   - **记账**：`baselineMeta`（第一次建云端）/ `nextMeta`（同步成功后刷新基准线）
 *     ——「谁对齐了就写谁」是这里最容易出错的地方：冲突中的题库必须保持旧基准，
 *     否则下一轮会误判成「云端改过」而把本地改动悄悄拉掉。
 */

import {
  STORAGE_KEY_GENERAL,
  STORAGE_KEY_UI_STATE,
  STORAGE_PREFIX_QUESTIONS,
  STORAGE_PREFIX_STATE,
} from "@/config";
import { uiStateStore } from "@/features/uiState/uiStateStore";
import {
  GIST_GENERAL_FILE,
  bankIdFromRowKey,
  bankRowKey,
  shardIndexOf,
  type BankAction,
  type RemoteBank,
  type RemoteState,
  type SyncConflict,
  type SyncMeta,
  type SyncPlan,
  type SyncRowMeta,
} from "./types";
import { bankFullHash, type BankRecord, type CollectedState } from "./collect";
import type { GeneralSnapshot } from "./types";
import { attachDeviceLocal } from "./model/policy";
import {
  applyRemoteValue,
  clearMtime,
  loadSyncMeta,
  mtimeKeyOf,
  readLocal,
  removeLocal,
  saveSyncMeta,
  writeLocal,
} from "./storage";
import { notifyStorageWrite } from "@/lib/storageBus";
import { debugLog, sessionSummary } from "@/lib/debug";

/**
 * 同步之后云端一共有几个题库。
 *
 * 不能直接用本地题库数：被冲突冻住的分片里，「本地已删、云端还在」的题库
 * 这一轮不会从云端消失，直接数本地会少报。
 */
export function remoteBankCount(plan: SyncPlan): number {
  return plan.actions.filter((action) => {
    if (action.kind === "remove-remote") {
      // 没能删掉（分片被冲突冻住）→ 云端那份还在
      return !settledThisRound(plan, action);
    }
    if (action.kind === "remove-local") return false; // 云端本来就没有
    return true;
  }).length;
}

/**
 * 这个题库这一轮真的对齐了吗？
 *
 * 「要上传」和「真的传上去了」不是一回事：含未裁决冲突的分片整体冻结，
 * 同一片里别的题库这一轮也就没上去——这时候绝不能给它写新基准线，
 * 否则下一次同步会把它误判成「云端改过」而把本地改动悄悄拉掉。
 */
export function settledThisRound(plan: SyncPlan, action: BankAction): boolean {
  switch (action.kind) {
    case "conflict":
      return false;
    case "upload":
    case "remove-remote":
      return plan.pushShards.includes(shardIndexOf(action.bankId));
    case "in-sync":
    case "download":
    case "remove-local":
      return true;
  }
}

/**
 * 盘上那份「第一次看到冲突」的记录，滤掉已经作废的。
 *
 * 一条记录作废有两种情况：
 *   - 这一行的**基准线不比它旧**（`syncedAt >= 记录时间`）：那次冲突已经裁决并
 *     同步过了——对账不会给冲突中的题库写新基准线，所以只要基准线追上了记录时间，
 *     就说明是裁决之后重写的。拿它当「冲突发生时间」会把一个早已解决的老冲突搬出来；
 *   - 本地已经没有这个题库：记录没有意义了。
 *
 * 反过来，基准线比记录**旧**说明冲突还在原地，那正是要保住的那个时间——
 * 刷新页面、关掉再打开同步，它都不该变。
 */
export function pruneConflictSeen(meta: SyncMeta): Record<string, number> {
  const kept: Record<string, number> = {};
  for (const [bankId, at] of Object.entries(meta.conflicts)) {
    if (!(at > 0)) continue;
    const row = meta.rows[bankRowKey(bankId)];
    if (row !== undefined && row.syncedAt >= at) continue;
    if (readLocal(STORAGE_PREFIX_QUESTIONS + bankId) === null) continue;
    kept[bankId] = at;
  }
  return kept;
}

/** 把「第一次看到冲突」的记录写回同步元数据（整份读改写，只动 `conflicts` 一段）。 */
export function saveConflictSeen(seen: Record<string, number>): void {
  saveSyncMeta({ ...loadSyncMeta(), conflicts: seen });
}

/**
 * `BankAction` → 给 UI 看的冲突条目。
 *
 * 冲突的单位是题库，所以提示里直接写题库名——用户看到 `banks-3.json`
 * 根本不知道自己在选什么。
 */
export function toConflict(
  action: BankAction,
  detectedAt: number | undefined,
  remoteAt: number,
): SyncConflict {
  return {
    bankId: action.bankId,
    name: action.name,
    // 判定层给的是具体理由（"题目两边都改过" / "云端改过题目，本机这边已经删了它"…），
    // 比一句通用的"两边都改过"更能帮用户判断该保留哪边。
    detail: action.reason || "这个题库本机和云端都改过",
    localAt: action.localAt,
    remoteHash: action.remoteHash ?? "",
    detectedAt,
    remoteAt,
  };
}

// ── 落盘 ────────────────────────────────────────────────────────────────────

/**
 * 把「可同步的状态」写回某个题库，**同时保留本机的设备本地字段**。
 *
 * 云端 / 合并结果里没有 `ui` / `filterType` / `quizSession` 这些字段
 * （它们不参与同步，见 `model/policy.ts`）。直接覆盖会让本机的界面状态和
 * 屏上会话凭空消失——所以写回前先把本机那份贴回去。
 *
 * 这里是**唯一**把状态落盘的入口（拉取与合并都走它），漏一处就会丢本机状态。
 */
export function applyRemoteState(bankId: string, syncable: unknown): void {
  const stateKey = STORAGE_PREFIX_STATE + bankId;
  const existing = (() => {
    const raw = readLocal(stateKey);
    if (raw === null) return undefined;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return undefined;
    }
  })();
  const next = attachDeviceLocal(syncable, existing);
  if (next === undefined) {
    removeLocal(stateKey);
    // 删除也是一次外部改写：不广播的话盘上没了、内存里还留着那一份。
    // 存在的那一支由 `applyRemoteValue` 统一广播（见 `@/lib/storageBus`）。
    notifyStorageWrite(stateKey);
  } else {
    applyRemoteValue(stateKey, JSON.stringify(next));
    // 诊断：写回本地的到底是哪一份（判定说"合并"时，这里能看出合并结果长什么样）
    debugLog("sync:write", `${bankId.slice(0, 4)} ← ${sessionSummary(next)}`);
  }
}

/**
 * 把一个题库写进 localStorage（拉取用）。
 *
 * 拉取**不碰 mtime**（见 `applyRemoteValue`）：这份内容来自云端，
 * 不是这台设备改的，记成「本地改动」会让下一次同步白推一遍甚至撞成冲突。
 */
export function writeBankLocally(bank: {
  bankId: string;
  snapshot: { questions: unknown[]; state?: unknown };
}): void {
  const questionsKey = STORAGE_PREFIX_QUESTIONS + bank.bankId;
  const stateKey = STORAGE_PREFIX_STATE + bank.bankId;

  applyRemoteValue(questionsKey, JSON.stringify(bank.snapshot.questions));
  // `state == null` = 云端这份没有进度 = 就是没有进度（跟着云端走，别留一份孤儿进度）。
  // `== null` 而不是 `=== undefined`：两者是同一个意思，原样写下去会在盘上留下
  // 字符串 `"null"`，然后被下游 `hasState` 误判成「有进度」。
  applyRemoteState(bank.bankId, bank.snapshot.state);
  clearMtime(questionsKey);
  clearMtime(stateKey);
}

/**
 * 拉取之后把这个题库补进 `general.library`（只补 `mode`）。
 *
 * 为什么非得补：`collectLocalState` 是从库列表里取 `mode` 的，而**进度哈希**
 * 虽然不看 mode、**内容哈希**却看——库列表里没有这个题库时它会按默认的 `quiz`
 * 算，于是同一份题库在本地与云端算出两个哈希，下一轮同步平白判成「题目不一样」。
 * 库列表的权威是 `_general.json`（下一轮合并会把它补全），这里只是**先把哈希
 * 口径对齐**，不碰名字 / 顺序那些真正的列表内容。
 */
export function ensureLibraryEntry(
  bankId: string,
  mode: "quiz" | "memory",
): void {
  const raw = readLocal(STORAGE_KEY_GENERAL);
  if (raw === null) return;
  let general: { library?: unknown };
  try {
    general = JSON.parse(raw) as { library?: unknown };
  } catch {
    return;
  }
  if (!Array.isArray(general.library)) return;
  const entry = general.library.find(
    (item): item is { id?: unknown; hash?: unknown } => {
      if (item === null || typeof item !== "object") return false;
      const record = item as { id?: unknown; hash?: unknown };
      return record.id === bankId || record.hash === bankId;
    },
  );
  if (entry === undefined) return; // 列表里没有它：那是 general 的事，别在这里插队
  if ((entry as { mode?: unknown }).mode === mode) return;
  (entry as { mode?: unknown }).mode = mode;
  applyRemoteValue(STORAGE_KEY_GENERAL, JSON.stringify(general));
}

/** 删掉本地一个题库的题目与进度。 */
export function removeBankLocally(bankId: string): void {
  const questionsKey = STORAGE_PREFIX_QUESTIONS + bankId;
  const stateKey = STORAGE_PREFIX_STATE + bankId;
  removeLocal(questionsKey);
  removeLocal(stateKey);
  clearMtime(questionsKey);
  clearMtime(stateKey);
  uiStateStore.removeBankState(bankId);
}

function rollbackLocalSnapshot(
  snapshot: ReadonlyMap<string, string | null>,
): void {
  // 先删除本轮新增的键以释放配额，再回填既有键值
  for (const [key, prev] of snapshot) {
    if (prev === null) {
      try {
        removeLocal(key);
      } catch {
        /* ignore rollback failure */
      }
    }
  }
  for (const [key, prev] of snapshot) {
    if (prev !== null) {
      try {
        writeLocal(key, prev);
      } catch {
        /* ignore rollback failure */
      }
    }
  }
  uiStateStore.resetCache();
}

function writeRemoteStateRaw(bankId: string, syncable: unknown): string {
  const stateKey = STORAGE_PREFIX_STATE + bankId;
  const existing = (() => {
    const raw = readLocal(stateKey);
    if (raw === null) return undefined;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return undefined;
    }
  })();
  const next = attachDeviceLocal(syncable, existing);
  if (next === undefined) {
    removeLocal(stateKey);
  } else {
    writeLocal(stateKey, JSON.stringify(next));
    debugLog("sync:write", `${bankId.slice(0, 4)} ← ${sessionSummary(next)}`);
  }
  return stateKey;
}

function ensureLibraryEntryRaw(
  bankId: string,
  mode: "quiz" | "memory",
): boolean {
  const raw = readLocal(STORAGE_KEY_GENERAL);
  if (raw === null) return false;
  let general: { library?: unknown };
  try {
    general = JSON.parse(raw) as { library?: unknown };
  } catch {
    return false;
  }
  if (!Array.isArray(general.library)) return false;
  const entry = general.library.find(
    (item): item is { id?: unknown; hash?: unknown } => {
      if (item === null || typeof item !== "object") return false;
      const record = item as { id?: unknown; hash?: unknown };
      return record.id === bankId || record.hash === bankId;
    },
  );
  if (entry === undefined) return false;
  if ((entry as { mode?: unknown }).mode === mode) return false;
  (entry as { mode?: unknown }).mode = mode;
  writeLocal(STORAGE_KEY_GENERAL, JSON.stringify(general));
  return true;
}

/**
 * 原子地把计划中的本地写操作（删除题库、写入下载题库、更新 general）落盘。
 *
 * 顺序：先删除 `remove-local` 释放配额 → 再写入 `download` 题库 → 最后写 `general`
 * （避免 `general.library` 指向尚未落盘的题库）。写入前快照所有受影响键，
 * 若中途发生 `QuotaExceededError` 等异常则完整回滚并重新抛出，绝不留下半截状态。
 */
export function applyPlanLocally(params: {
  plan: SyncPlan;
  remote: RemoteState;
}): void {
  const { plan, remote } = params;
  const removals: string[] = [];
  const downloads: RemoteBank[] = [];

  for (const action of plan.actions) {
    if (action.kind === "remove-local") {
      removals.push(action.bankId);
    } else if (action.kind === "download") {
      const bank = remote.banks.get(action.bankId);
      if (bank) downloads.push(bank);
    }
  }

  if (
    !plan.generalChangedLocal &&
    removals.length === 0 &&
    downloads.length === 0
  ) {
    return;
  }

  const snapshot = new Map<string, string | null>();
  const capture = (key: string) => {
    if (!snapshot.has(key)) snapshot.set(key, readLocal(key));
  };

  capture(STORAGE_KEY_GENERAL);
  capture(STORAGE_KEY_UI_STATE);
  for (const bankId of removals) {
    const qKey = STORAGE_PREFIX_QUESTIONS + bankId;
    const sKey = STORAGE_PREFIX_STATE + bankId;
    capture(qKey);
    capture(sKey);
    capture(mtimeKeyOf(qKey));
    capture(mtimeKeyOf(sKey));
  }
  for (const bank of downloads) {
    const qKey = STORAGE_PREFIX_QUESTIONS + bank.bankId;
    const sKey = STORAGE_PREFIX_STATE + bank.bankId;
    capture(qKey);
    capture(sKey);
    capture(mtimeKeyOf(qKey));
    capture(mtimeKeyOf(sKey));
  }

  const touchedKeys = new Set<string>();
  try {
    for (const bankId of removals) {
      const qKey = STORAGE_PREFIX_QUESTIONS + bankId;
      const sKey = STORAGE_PREFIX_STATE + bankId;
      removeLocal(qKey);
      removeLocal(sKey);
      clearMtime(qKey);
      clearMtime(sKey);
      touchedKeys.add(qKey);
      touchedKeys.add(sKey);
    }

    for (const bank of downloads) {
      const qKey = STORAGE_PREFIX_QUESTIONS + bank.bankId;
      writeLocal(qKey, JSON.stringify(bank.snapshot.questions));
      touchedKeys.add(qKey);
      const sKey = writeRemoteStateRaw(bank.bankId, bank.snapshot.state);
      touchedKeys.add(sKey);
      clearMtime(qKey);
      clearMtime(sKey);
    }

    if (plan.generalChangedLocal) {
      writeLocal(STORAGE_KEY_GENERAL, JSON.stringify(plan.general));
      touchedKeys.add(STORAGE_KEY_GENERAL);
    }

    for (const bank of downloads) {
      if (ensureLibraryEntryRaw(bank.bankId, bank.snapshot.mode)) {
        touchedKeys.add(STORAGE_KEY_GENERAL);
      }
    }

    for (const bankId of removals) {
      uiStateStore.removeBankState(bankId);
    }
  } catch (error) {
    rollbackLocalSnapshot(snapshot);
    for (const key of touchedKeys) {
      notifyStorageWrite(key);
    }
    throw error;
  }

  for (const key of touchedKeys) {
    notifyStorageWrite(key);
  }
}

/** 「本地就是云端」时的基准线（第一次创建云端之后写一次）。 */
export function baselineMeta(
  state: CollectedState,
  remoteUpdatedAt: number,
): SyncMeta {
  const now = Date.now();
  const rows: Record<string, SyncRowMeta> = {};
  for (const bank of state.banks.values()) {
    rows[bankRowKey(bank.bankId)] = {
      // `remoteHash` = 完整哈希（有没有没推上去的东西），`contentHash` = 只含题目
      remoteHash: bankFullHash(bank.snapshot),
      contentHash: bank.contentHash,
      syncedAt: now,
      remoteUpdatedAt,
      shard: bank.shard,
      mode: bank.snapshot.mode,
      snapshot: ledgerSnapshot(bank.snapshot),
    };
  }
  return {
    lastSyncedAt: now,
    bootstrapped: true,
    rows,
    generalBaseline: state.general,
    // 刚建出来的云端不可能有冲突记录，但整份重写时也得给全（旧记录用不上）
    conflicts: {},
  };
}

/**
 * 记账里那份「上次同步成功时这个题库长什么样」——**只留三方合并真正要用的部分**。
 *
 * 以前这里是**整份快照**（含 `questions`），于是账本把每个题库的题目**又存了一遍**。
 * 实测 200 题的题库：`quiz_app_questions_X` 37 071 B，而 `quiz_app_sync_meta`
 * 37 532 B——本地占用直接翻倍，而它正是最容易先撞上 localStorage 配额的那个键。
 *
 * 真正读它的只有一处：`buildSyncPlan` 把它当**三方参照**交给 `decideBankSync`，
 * 而 `sameProgress` 只从里面读 `state`。所以 `mode` + `state` 就够，
 * 题目数组是纯粹的冗余。
 *
 * 老账本里带 `questions` 也能照常读（多出来的字段没人看），下一轮同步顺手被这份瘦身版覆盖。
 */
function ledgerSnapshot(snapshot: {
  mode: "quiz" | "memory";
  state?: unknown;
}): { mode: "quiz" | "memory"; state?: unknown } {
  return snapshot.state == null
    ? { mode: snapshot.mode }
    : { mode: snapshot.mode, state: snapshot.state };
}

/** 本轮结束后确认与云端一致的快照（记账用，不含未上传的并发本地改动）。 */
export interface SettledState {
  general: GeneralSnapshot;
  banks: ReadonlyMap<
    string,
    Pick<BankRecord, "shard" | "contentHash" | "snapshot">
  >;
}

/**
 * 同步成功之后更新基准线。
 *
 * 只给「这次真的对齐了的」题库写新基准，且**只记本轮确认与云端一致的快照**
 * （`settled`）：冲突中的题库保持旧基准；在网络请求期间本地新产生的、尚未上传
 * 的改动绝不能混进基准，否则下一轮会把云端旧数据误判成「云端有更新」覆盖回来。
 * 已经删掉的题库连同它的行一起清掉。
 */
export function nextMeta(params: {
  previous: SyncMeta;
  settled: SettledState;
  plan: SyncPlan;
  remoteUpdatedAt: number;
  now: number;
}): SyncMeta {
  const { previous, settled, plan, remoteUpdatedAt, now } = params;
  const rows: Record<string, SyncRowMeta> = { ...previous.rows };

  for (const action of plan.actions) {
    const key = bankRowKey(action.bankId);
    const bank = settled.banks.get(action.bankId);
    switch (action.kind) {
      // 这一轮结束后本地与云端确认一致的快照（download 是刚落盘的云端快照、
      // upload 是本次实际上传成功的分片快照、in-sync 是规划时确认一致的那份），
      // 下一轮以此作为单边改动判定的基准。
      case "download":
      case "upload":
      case "in-sync":
        if (!settledThisRound(plan, action)) break; // 分片被冲突冻住了，保持旧基准
        if (bank === undefined) {
          delete rows[key];
          break;
        }
        rows[key] = {
          remoteHash: bankFullHash(bank.snapshot),
          contentHash: bank.contentHash,
          syncedAt: now,
          remoteUpdatedAt,
          shard: bank.shard,
          mode: bank.snapshot.mode,
          snapshot: ledgerSnapshot(bank.snapshot),
        };
        break;

      case "remove-local":
      case "remove-remote":
        if (!settledThisRound(plan, action)) break;
        delete rows[key];
        break;

      case "conflict":
        // 保持旧基准，等用户裁决
        break;
    }
  }

  // 旧版记账里没有 `snapshot` 的行：这一轮没被上面几个分支更新到的，借着
  // 已确认对齐的那份补上——下一轮比对进度时才有三方参照可用。
  for (const [key, row] of Object.entries(rows)) {
    const bankId = bankIdFromRowKey(key);
    if (bankId === null) continue;
    const aligned = settled.banks.get(bankId);
    if (aligned === undefined) continue;
    if (row.snapshot === undefined)
      row.snapshot = ledgerSnapshot(aligned.snapshot);
    row.mode ??= aligned.snapshot.mode;
  }

  // 处于冲突或同分片被冲突冻结的题库必须保留旧基准行
  const unsettledIds = new Set(
    plan.actions
      .filter((action) => !settledThisRound(plan, action))
      .map((action) => action.bankId),
  );

  // 本地已经不存在的题库（以及老格式遗留的分片行）不再留着
  for (const key of Object.keys(rows)) {
    if (key === GIST_GENERAL_FILE) {
      delete rows[key];
      continue;
    }
    const bankId = bankIdFromRowKey(key);
    if (bankId === null) {
      // 老格式（banks-N.json）的行：新格式写完之后就没用了
      delete rows[key];
      continue;
    }
    if (!settled.banks.has(bankId) && !unsettledIds.has(bankId)) {
      delete rows[key];
    }
  }

  const next: SyncMeta = {
    lastSyncedAt: now,
    bootstrapped: true,
    rows,
    generalBaseline: settled.general,
    // 「第一次看到冲突」的记录原样带过去，再按**新的**基准线过一遍：这一轮
    // 裁决掉的冲突，基准线就比记录新了，那条记录当场作废（接着写回盘上）。
    // 不能整个丢掉：冲突还在的那些题库，下一轮对账得拿到原来那个时间。
    conflicts: previous.conflicts,
  };
  next.conflicts = pruneConflictSeen(next);
  return next;
}
