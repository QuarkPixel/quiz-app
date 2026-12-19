import {
  bankFullHash,
  syncableGeneralHash,
  type CollectedState,
} from "./collect";
import { bankIdFromRowKey, bankRowKey, type SyncMeta } from "./types";

/**
 * SHA-1 十六进制。
 *
 * 只用于「不是我们格式的文件」那种兜底哈希——正常路径统一用 `stableHash`
 * （比的是**内容**，不受对象键序影响）。
 */
export function sha1Hex(text: string): Promise<string> {
  return crypto.subtle
    .digest("SHA-1", new TextEncoder().encode(text))
    .then((buf) =>
      [...new Uint8Array(buf)]
        .map((b) => b.toString(16).padStart(2, "0"))
        .join(""),
    );
}

/**
 * 本地和「上次同步成功的基准」比，有没有对不上的地方。
 *
 * 比的是**内容哈希**而不是 mtime：应用启动时会把配置 / 进度原样重写一遍，
 * mtime 永远是新鲜的，只看 mtime 会让指示点一直黄着。
 */
export function hasPendingLocalChanges(
  meta: SyncMeta,
  local: CollectedState,
): boolean {
  // 从来没同步成功过 → 当然还没同步
  if (meta.generalBaseline === null) return true;
  if (
    syncableGeneralHash(local.general) !==
    syncableGeneralHash(meta.generalBaseline)
  ) {
    return true;
  }

  const seen = new Set<string>();
  for (const bank of local.banks.values()) {
    const key = bankRowKey(bank.bankId);
    seen.add(key);
    const row = meta.rows[key];
    // 没有基准 = 这个题库还没上去过；内容不一样 = 同步之后又改了
    // 比的是**完整**哈希（题目 + 进度）：回答的是「还有没有没推上去的东西」。
    if (row === undefined || row.remoteHash !== bankFullHash(bank.snapshot)) {
      return true;
    }
  }

  // 记账里还有、本地已经没有的题库 = 删除还没推到云端
  for (const key of Object.keys(meta.rows)) {
    if (bankIdFromRowKey(key) !== null && !seen.has(key)) return true;
  }

  return false;
}
