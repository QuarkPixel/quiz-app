/**
 * 填空题的逐字符 diff 编排层。
 *
 * 答错时，从答案模式展开的合法候选中选出与用户输入最相似的一条
 * (similarityRatio ≥ 阈值)，生成可在输入框内渲染的差异片段，帮用户一眼
 * 看出是哪个字符打错/漏掉。支持普通文本以及含 `=`、`/`、`()`、占位词
 * （`sb` / `sth` / `one's` / `to do` 等）的特殊格式答案。
 *
 * 比较口径与判分一致：都按 extractLetters 归一化（全角转半角、小写、忽略空格与标点）。
 * 但**渲染时还原原始文本样貌**——通过 extractLetters 保留的原串下标，把
 * 归一化比较的结果映射回原文，保留大小写/空格/标点。用户已经输入的分隔符
 * 优先保留；缺失内容跨词时，再用答案侧分隔符补出自然阅读位置。
 */

import {
  expandAnswerCandidates,
  extractLetters,
  isApostrophe,
  type LetterPos,
} from "../../../features/quiz/answerMatcher";
import { diffTokens, type DiffTokenOp } from "../../../lib/textDiff";

/**
 * 填空题答错时，输入与最佳候选答案的相似度达到该阈值才在输入框内展示逐字符 diff。
 * 低于阈值视为「基本写错」，diff 会满屏标红、没有参考价值，故不展示。
 * 相似度量纲：2·LCS / (|a| + |b|)。
 */
const BLANK_DIFF_SIMILARITY_THRESHOLD = 0.8;

export type BlankDiffSegmentType =
  | "equal" // 一致（含被忽略的空格/标点，原样显示）
  | "extra" // 用户多打的（标红删除线）
  | "missing"; // 用户漏掉的（灰显，取答案原文）

export interface BlankDiffSegment {
  type: BlankDiffSegmentType;
  text: string;
}

interface CandidateMatch {
  candidate: string;
  answerLetters: LetterPos[];
  ops: DiffTokenOp[];
  ratio: number;
  edits: number;
  normLength: number;
}

/** 计算每个抽取字母是否为词首（首字母，或与前一字母之间隔着空白/非撇号分隔符） */
function computeWordStarts(raw: string, letters: LetterPos[]): boolean[] {
  return letters.map((letter, k) => {
    if (k === 0) return true;
    const prev = letters[k - 1];
    const gap = raw.slice(prev.index + prev.length, letter.index);
    if (gap.length === 0) return false;
    // 词内撇号（one's / can't）不视为新词边界
    for (const ch of gap) {
      if (!isApostrophe(ch)) return true;
    }
    return false;
  });
}

/** 从合法候选中选出与用户输入最贴近的一条 */
function pickBestCandidate(
  userTokens: readonly string[],
  userWordStarts: boolean[],
  candidates: string[],
): CandidateMatch | null {
  let best: CandidateMatch | null = null;

  for (const candidate of candidates) {
    const answerLetters = extractLetters(candidate);
    if (answerLetters.length === 0) continue;

    const answerTokens = answerLetters.map((c) => c.norm);
    const answerWordStarts = computeWordStarts(candidate, answerLetters);
    const ops = diffTokens(userTokens, answerTokens, {
      fromWordStarts: userWordStarts,
      toWordStarts: answerWordStarts,
    });

    let lcs = 0;
    let edits = 0;
    for (const op of ops) {
      if (op.type === "equal") lcs += op.tokens.length;
      else edits += op.tokens.length;
    }

    const ratio = (2 * lcs) / (userTokens.length + answerTokens.length);
    const current: CandidateMatch = {
      candidate,
      answerLetters,
      ops,
      ratio,
      edits,
      normLength: answerTokens.length,
    };

    if (
      !best ||
      current.ratio > best.ratio ||
      (current.ratio === best.ratio && current.edits < best.edits) ||
      (current.ratio === best.ratio &&
        current.edits === best.edits &&
        current.normLength < best.normLength)
    ) {
      best = current;
    }
  }

  return best;
}

/**
 * 计算单个空的 diff 片段；返回 null 表示「不该展示 diff」：
 * 输入或答案为空、或与所有合法候选的最高相似度低于阈值。
 */
export function computeBlankDiff(
  userInput: string,
  answer: string,
): BlankDiffSegment[] | null {
  const userLetters = extractLetters(userInput);
  if (userLetters.length === 0) return null;

  const candidates = expandAnswerCandidates(answer);
  if (candidates.length === 0) return null;

  const userTokens = userLetters.map((c) => c.norm);
  const userWordStarts = computeWordStarts(userInput, userLetters);
  const best = pickBestCandidate(userTokens, userWordStarts, candidates);
  if (!best || best.ratio < BLANK_DIFF_SIMILARITY_THRESHOLD) {
    return null;
  }

  const { candidate, answerLetters, ops } = best;
  const segments: BlankDiffSegment[] = [];
  const push = (type: BlankDiffSegmentType, text: string): void => {
    if (text.length === 0) return;
    const last = segments[segments.length - 1];
    if (last && last.type === type) last.text += text;
    else segments.push({ type, text });
  };

  // 在 userNorm/answerNorm 上做 diff，再用 ui/ai 游标映射回原始下标。
  let ui = 0; // userLetters 游标
  let ai = 0; // answerLetters 游标
  let cursor = 0; // userInput 中下一个待输出的原始下标（用于补齐被跳过的空格/标点）
  let answerCursor = 0; // candidate 中下一个待考虑的原始下标（用于补齐答案侧分隔符）

  // 输出用户原文里 [cursor, index) 这段被忽略的字符，原样、归为 equal。
  const flushUserIgnoredBefore = (index: number): string => {
    const text = index > cursor ? userInput.slice(cursor, index) : "";
    push("equal", text);
    cursor = index;
    return text;
  };

  // 若用户侧没有可用分隔符，使用答案侧分隔符避免缺失内容和相邻词粘连。
  const flushAnswerIgnoredBefore = (index: number): string => {
    const text =
      index > answerCursor ? candidate.slice(answerCursor, index) : "";
    push("equal", text);
    answerCursor = index;
    return text;
  };

  for (const op of ops) {
    if (op.type === "insert") {
      // 用户漏掉的字符：取答案原文。
      // 仅当答案侧在缺失内容前本身有分隔符（即缺的是新词/词首）时，才先把用户侧分隔符
      // 输出在 missing 之前；若答案侧紧贴前一个字母（词尾/词中漏字，如 attitud → attitude），
      // 必须先把 missing 紧贴前词输出，再由后续 token 把用户侧空格输出在后面。
      const firstAnswerIndex = answerLetters[ai].index;
      if (firstAnswerIndex > answerCursor) {
        const nextUserIndex =
          ui < userLetters.length ? userLetters[ui].index : userInput.length;
        const userGap = flushUserIgnoredBefore(nextUserIndex);
        if (userGap.length === 0) {
          flushAnswerIgnoredBefore(firstAnswerIndex);
        } else {
          answerCursor = firstAnswerIndex;
        }
      }

      let text = "";
      for (let k = 0; k < op.tokens.length; k++) {
        const answerLetter = answerLetters[ai];
        // 连续缺失跨词时保留答案侧词间分隔符，避免多个缺失词粘连在一起
        if (k > 0 && answerLetter.index > answerCursor) {
          text += candidate.slice(answerCursor, answerLetter.index);
        }
        const answerEnd = answerLetter.index + answerLetter.length;
        text += candidate.slice(answerLetter.index, answerEnd);
        answerCursor = answerEnd;
        ai++;
      }
      push("missing", text);
    } else {
      // equal / delete 都来自用户侧：逐逻辑字符还原用户原文（保留大小写与完整代理对/组合音标）。
      const type: BlankDiffSegmentType =
        op.type === "delete" ? "extra" : "equal";
      for (let k = 0; k < op.tokens.length; k++) {
        const userLetter = userLetters[ui];
        const userGap = flushUserIgnoredBefore(userLetter.index);
        if (op.type === "equal") {
          const answerIndex = answerLetters[ai].index;
          if (userGap.length === 0) {
            flushAnswerIgnoredBefore(answerIndex);
          } else {
            answerCursor = answerIndex;
          }
        } else if (userGap.length > 0 && ai < answerLetters.length) {
          answerCursor = answerLetters[ai].index;
        }
        const userEnd = userLetter.index + userLetter.length;
        push(type, userInput.slice(userLetter.index, userEnd));
        cursor = userEnd;
        ui++;
        if (op.type === "equal") {
          const answerLetter = answerLetters[ai];
          answerCursor = answerLetter.index + answerLetter.length;
          ai++;
        }
      }
    }
  }
  // 末尾被忽略的字符（如句尾标点/空格）。
  flushUserIgnoredBefore(userInput.length);

  return segments;
}
