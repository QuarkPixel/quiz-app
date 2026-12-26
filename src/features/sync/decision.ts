/**
 * 一个题库这一轮该做什么——**唯一的决定处**（纯函数）。
 *
 * ── 旧版错在哪 ──────────────────────────────────────────────────────────────
 *
 * 旧版分两步：`judgeBank` 先按 mtime 猜一个方向（push / pull / skip / conflict），
 * 再由 `decideBank` 用内容哈希去改判，最后 `buildSyncPlan` 还可能再改一次。
 * 三个地方都能"决定"，于是没有任何一处能回答"本地到底会不会被写"。
 * 线上表现就是：单设备（同一份数据、同一路写入）也会被判定成 pull，把云端
 * 那份写回本地；或者在冲突还没裁决时顺手把别的题库改了。
 *
 * ── 现在的规矩 ──────────────────────────────────────────────────────────────
 *
 * **只看内容，不看时钟。** 一条判别联合、一次算清：
 *
 *   | 情况                                   | 决定            | 本地 |
 *   |----------------------------------------|-----------------|------|
 *   | 两边都没有                              | `in-sync`       | 不写 |
 *   | 内容 + 进度都一样                       | `in-sync`       | 不写 |
 *   | 内容一样，仅本地相对基准改过             | `upload`        | 不写 |
 *   | 内容一样，仅云端相对基准改过             | `download`      | 写   |
 *   | 内容一样，两边都改过 / 无基准且都有进度  | `conflict`      | 不写 |
 *   | 内容分叉，只有一边相对基准改过          | `upload`/`download` | 视方向 |
 *   | 内容分叉，两边都改过 / 没有基准         | `conflict`      | 不写 |
 *   | 只有本地有（云端删了）                  | `remove-local`  | 删   |
 *   | 只有云端有（本地删了）                  | `remove-remote` | 不写 |
 *
 * **云端的进度与基准一致时，这一轮绝不会写本地**：判定里先比「谁相对基准改过」
 * （`sameProgress`，剥掉设备本地字段），云端没动就直接落 `upload` / `in-sync`。
 * 绝不做进度逐字段合并，它正是"我在同一台设备上做题，云端不该反过来覆盖我"的硬保证。
 *
 * 判定不依赖 mtime，所以**同一条内容无论同步多少次，答案都一样**：上传成功之后
 * 本地与云端内容相等，下一轮必然落在 `in-sync`，不可能再写本地一次。
 *
 * `upload` 这一支是"本地只读"的落点：调用方执行它时**只允许上传**，不许碰
 * localStorage 里的进度（见 `engine` 的 `execute` 与 `BankAction` 的说明）。
 */

import { sameProgress } from "./model/policy";
import type { BankConflictKind, BankSyncKind } from "./types";

/** 决定要看的那一侧。 */
export interface BankView {
  /** 题目 + 模式的内容哈希（不含进度） */
  contentHash: string;
  /** 进度哈希（`state` 整段）；只用于快速判断"完全一致" */
  progressHash: string;
  /** 完整快照（题目 + state），供三方合并使用 */
  snapshot: unknown;
  /** 这一侧有没有进度（`state != null`）。没有基准时用它判断谁"没什么可丢"。 */
  hasState: boolean;
}

export interface DecideBankParams {
  local?: BankView;
  remote?: BankView;
  /**
   * 上次同步成功时这个题库的快照（三方参照）。
   *
   * 没有它也能合并（退化成"两边各取更靠前的"），但分不清"谁改过"：
   * 内容分叉时只能判冲突。
   */
  baseSnapshot?: unknown;
  /**
   * 上次同步成功时这个题库的**内容**哈希。
   *
   * 只认题库行的 `contentHash`。老记账里没有这个字段（那时的行是按文件记的），
   * 读不到就当"没有可信基准"——宁可问一次，也不拿文件级哈希冒充题库级。
   */
  baseContentHash?: string;
  /**
   * 云端当前分片里这个题库的内容哈希。
   *
   * 只在"只有本地有"时有意义：`remote` 为 `undefined` 只能说明云端题库表里没有它，
   * 分不清"云端删了"还是"云端改了题目所以按 hash 对不上"。查得到且与基准不同
   * = 云端改过（删除不能压过编辑）；查不到 = 云端确实没有它 = 真删除。
   */
  cloudContentHash?: string;
  /** 记账里有没有这个题库的行 = 上一次同步时它在不在云端。 */
  hadBaseline: boolean;
}

export type BankDecision =
  | {
      kind: Exclude<BankSyncKind, "conflict">;
      /** 给人看 / 排查用的理由，UI 的冲突说明直接用它。 */
      reason: string;
    }
  | {
      kind: "conflict";
      conflictKind: BankConflictKind;
      /** 给人看 / 排查用的理由，UI 的冲突说明直接用它。 */
      reason: string;
    };

export function decideBankSync(params: DecideBankParams): BankDecision {
  const { local, remote } = params;

  // ── 两边都有 ──
  if (local !== undefined && remote !== undefined) {
    if (local.contentHash === remote.contentHash) {
      if (local.progressHash === remote.progressHash) {
        return { kind: "in-sync", reason: "内容与进度都一致" };
      }

      // 绝不做进度逐字段合并：单边相对基准改动直接整份覆盖，两边都改动则交由用户二选一。
      const hasBaseState =
        params.baseSnapshot !== undefined && params.baseSnapshot !== null;
      const localChanged =
        !hasBaseState || !sameProgress(params.baseSnapshot, local.snapshot);
      const remoteChanged =
        !hasBaseState || !sameProgress(params.baseSnapshot, remote.snapshot);

      if (!localChanged && !remoteChanged) {
        return { kind: "in-sync", reason: "内容与进度都一致" };
      }
      if (localChanged && !remoteChanged) {
        return { kind: "upload", reason: "本地进度已更新，云端未改动" };
      }
      if (!localChanged && remoteChanged) {
        return { kind: "download", reason: "云端进度已更新，本地未改动" };
      }

      if (!hasBaseState) {
        if (!local.hasState && remote.hasState) {
          return { kind: "download", reason: "云端已有进度，本机无进度" };
        }
        if (local.hasState && !remote.hasState) {
          return { kind: "upload", reason: "本地已有进度，云端无进度" };
        }
      }

      return {
        kind: "conflict",
        conflictKind: "both-present",
        reason: hasBaseState
          ? "进度两边都改过"
          : "进度不一致，且没有上次同步的基准",
      };
    }

    // 内容分叉（题目 / 模式不一样）。按"相对上次同步谁改过"判。
    const hasBase = params.baseContentHash !== undefined;
    const localChanged =
      !hasBase || local.contentHash !== params.baseContentHash;
    const remoteChanged =
      !hasBase || remote.contentHash !== params.baseContentHash;

    if (localChanged && remoteChanged) {
      // 没有基准时只能比"谁手里有进度"：一边完全没做过这个题库，让路是安全的
      // （不会丢任何学习记录）；两边都做过才需要人来裁决。
      if (!hasBase) {
        if (!local.hasState && remote.hasState) {
          return { kind: "download", reason: "题目不一致，本机这边没有进度" };
        }
        if (local.hasState && !remote.hasState) {
          return { kind: "upload", reason: "题目不一致，云端那份没有进度" };
        }
      }
      return {
        kind: "conflict",
        conflictKind: "both-present",
        reason: hasBase ? "题目两边都改过" : "题目不一致，且没有上次同步的基准",
      };
    }
    if (localChanged) {
      return { kind: "upload", reason: "题目本地改过、云端没动" };
    }
    return { kind: "download", reason: "题目云端改过、本地没动" };
  }

  // ── 只有本地有 ──
  if (local !== undefined) {
    // 没有基准行 = 这台设备新导入的题库（或记账被清过）→ 传上去。
    if (!params.hadBaseline) {
      return { kind: "upload", reason: "本地新导入的题库" };
    }
    // 有基准行 = 上次同步时它还在云端。I3「删除不压过编辑」：
    // 若云端同分片实际改了题目，或本机相对基准改了题目 / 产生了新进度，一律判冲突。
    const cloudChanged =
      params.baseContentHash !== undefined &&
      params.cloudContentHash !== undefined &&
      params.cloudContentHash !== params.baseContentHash;
    if (cloudChanged) {
      return {
        kind: "conflict",
        conflictKind: "remote-deleted",
        reason: "云端已删或变更，本机仍保留该题库",
      };
    }
    const localContentChanged =
      params.baseContentHash !== undefined &&
      local.contentHash !== params.baseContentHash;
    if (localContentChanged) {
      return {
        kind: "conflict",
        conflictKind: "remote-deleted",
        reason: "云端已删除该题库，但本机修改了题目内容",
      };
    }
    const hasBaseState =
      params.baseSnapshot !== undefined && params.baseSnapshot !== null;
    const localProgressChanged =
      hasBaseState && !sameProgress(params.baseSnapshot, local.snapshot);
    if (localProgressChanged) {
      return {
        kind: "conflict",
        conflictKind: "remote-deleted",
        reason: "云端已删除该题库，但本机仍有新的学习进度",
      };
    }
    return { kind: "remove-local", reason: "云端删掉了这个题库" };
  }

  // ── 只有云端有 ──
  if (remote !== undefined) {
    if (!params.hadBaseline) {
      // 别的设备新导入的 → 拉下来（这是"云端更新"，但用户没在用它时不打断）。
      return { kind: "download", reason: "云端新增的题库" };
    }
    // I3「删除不压过编辑」：本机删掉了，但云端相对基准改了题目或产生了新进度 → 判冲突。
    const remoteContentChanged =
      params.baseContentHash !== undefined &&
      remote.contentHash !== params.baseContentHash;
    if (remoteContentChanged) {
      return {
        kind: "conflict",
        conflictKind: "local-deleted",
        reason: "云端改过题目，同时本机删掉了它",
      };
    }
    const hasBaseState =
      params.baseSnapshot !== undefined && params.baseSnapshot !== null;
    const remoteProgressChanged =
      hasBaseState && !sameProgress(params.baseSnapshot, remote.snapshot);
    if (remoteProgressChanged) {
      return {
        kind: "conflict",
        conflictKind: "local-deleted",
        reason: "云端有新的学习进度，同时本机删掉了它",
      };
    }
    return { kind: "remove-remote", reason: "本机删掉了这个题库" };
  }

  return { kind: "in-sync", reason: "两边都没有" };
}
