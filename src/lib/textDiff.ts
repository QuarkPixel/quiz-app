/**
 * textDiff.ts
 *
 * 通用逐字符 diff 与相似度，基于最长公共子序列（LCS）。纯字符串算法，
 * 不含任何题库/答案领域知识。题型层（如填空题的 diff 展示）在此之上组合。
 */

export type DiffOpType = "equal" | "delete" | "insert";

/** 一段连续的同类差异。delete=仅 from 有；insert=仅 to 有。 */
export interface DiffOp {
  type: DiffOpType;
  text: string;
}

/** 一段连续的同类 token 差异（用于逻辑字符簇 / 代理对安全对齐）。 */
export interface DiffTokenOp {
  type: DiffOpType;
  tokens: string[];
}

export interface DiffCharsOptions {
  /** 与 `from` 等长的词首标记：LCS 长度相同时优先对齐同为词首/非词首的字符，避免跨词错位吸附 */
  fromWordStarts?: readonly boolean[];
  /** 与 `to` 等长的词首标记 */
  toWordStarts?: readonly boolean[];
}

/**
 * 基于 LCS 的逐 token diff（按完整逻辑字符 / 码点对齐，绝不拆半个 UTF-16 代理对或组合音标）。
 */
export function diffTokens(
  from: readonly string[],
  to: readonly string[],
  options?: DiffCharsOptions,
): DiffTokenOp[] {
  const n = from.length;
  const m = to.length;
  const fromWS = options?.fromWordStarts;
  const toWS = options?.toWordStarts;
  const useWordBoundary =
    fromWS !== undefined &&
    toWS !== undefined &&
    fromWS.length === n &&
    toWS.length === m;

  // SCALE 严格大于任意可能的词边界奖励总和，保证 LCS 长度永远是第一目标
  const scale = useWordBoundary ? n + m + 1 : 1;

  // dp[i][j] = 最优对齐分数，多留一行一列哨兵 0。
  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    new Array<number>(m + 1).fill(0),
  );
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (from[i] === to[j]) {
        const bonus = useWordBoundary && fromWS[i] === toWS[j] ? 1 : 0;
        const take = dp[i + 1][j + 1] + scale + bonus;
        const skip = Math.max(dp[i + 1][j], dp[i][j + 1]);
        dp[i][j] = Math.max(take, skip);
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const ops: DiffTokenOp[] = [];
  const push = (type: DiffOpType, token: string): void => {
    const last = ops[ops.length - 1];
    if (last && last.type === type) last.tokens.push(token);
    else ops.push({ type, tokens: [token] });
  };

  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (from[i] === to[j]) {
      const bonus = useWordBoundary && fromWS[i] === toWS[j] ? 1 : 0;
      const take = dp[i + 1][j + 1] + scale + bonus;
      if (take >= dp[i + 1][j] && take >= dp[i][j + 1]) {
        push("equal", from[i]);
        i++;
        j++;
        continue;
      }
    }
    if (dp[i + 1][j] >= dp[i][j + 1]) {
      push("delete", from[i]);
      i++;
    } else {
      push("insert", to[j]);
      j++;
    }
  }
  while (i < n) push("delete", from[i++]);
  while (j < m) push("insert", to[j++]);
  return ops;
}

/**
 * 把 `from` 对齐到 `to` 的逐字符 diff（基于 LCS，按 Unicode 码点切片）。
 *   equal  —— 两边都有的字符
 *   delete —— 仅 `from` 有（相对 `to` 多出来的）
 *   insert —— 仅 `to` 有（相对 `from` 缺失的）
 * 连续同类字符合并成一个 DiffOp。
 *
 * 传入 `fromWordStarts` / `toWordStarts` 时，在保证 LCS 长度严格最大的前提下，
 * 优先选择词边界对齐更多的路径（避免如 "toward sth" vs "towards sth" 把 "sth" 的 s 吸到 "towards" 词尾）。
 */
export function diffChars(
  from: string,
  to: string,
  options?: DiffCharsOptions,
): DiffOp[] {
  return diffTokens(Array.from(from), Array.from(to), options).map((op) => ({
    type: op.type,
    text: op.tokens.join(""),
  }));
}

/**
 * 相似度比值，∈ [0, 1]。采用 2·LCS / (|a| + |b|)（Sørensen–Dice 形式，
 * 与 Python difflib SequenceMatcher.ratio 同量纲）。两个空串视为完全相同。
 */
export function similarityRatio(a: string, b: string): number {
  const fromTokens = Array.from(a);
  const toTokens = Array.from(b);
  if (fromTokens.length === 0 && toTokens.length === 0) return 1;
  let lcs = 0;
  for (const op of diffTokens(fromTokens, toTokens)) {
    if (op.type === "equal") lcs += op.tokens.length;
  }
  return (2 * lcs) / (fromTokens.length + toTokens.length);
}
