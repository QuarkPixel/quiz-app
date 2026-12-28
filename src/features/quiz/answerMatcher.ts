/**
 * answerMatcher.ts
 *
 * 填空题答案解析、完整回溯匹配与候选展开模块（判分与 diff 的单一真相来源）。
 *
 * 支持的答案语法：
 *   - 普通文本          原样匹配（忽略大小写、空格、标点、全角/半角差异；支持全 Unicode 字母/数字/数学符号）
 *   - A=B              等号分支，完整答案级选一即可，优先级高于斜杠
 *   - A/B/C            外层斜杠：支持整句选一及分支间共享前缀/后缀
 *   - (A/B/C)          括号内斜杠：词/短语级选一，支持完整回溯
 *   - (xxx)            括号内容可选（整体可省略）
 *   - \= \/ \( \) \\   反斜杠转义：将语法元字符（含全角）按普通分隔符处理，不触发分支或可选语法
 *   - 常见英语占位词    sb / sth / sp / sb's / one's / oneself / doing / to do 自动可选
 *   - 全角符号/字母数字 自动转半角
 *
 * 外层斜杠共享语义（严格防止越界跳过必选词）：
 *   - 未走完当前分支 B_i 就跳转（共享前缀，如 "the attitude to/towards sth." 选 towards）：
 *     必须从后续分支 B_j 的第 0 个 token 切入。
 *   - 走完当前分支 B_i 后跳转（共享后缀，如 "draw/reach/come to a conclusion" 选 draw）：
 *     可从后续分支 B_j 的第 1..len-1 个 token 切入。
 *   - 任意跳转到的后续分支必须实际消耗至少 1 个字符，防止空转跳过可选占位词误判通过。
 */

/**
 * 单词级英语占位词（规范化为纯小写字母序列）。
 * 这些词用户不输入也算正确（解析为可选 Group 节点）。
 */
const PLACEHOLDER_WORDS: readonly string[] = [
  "sb",
  "sth",
  "sp",
  "sbs", // sb's
  "ones", // one's / ones
  "oneself",
  "doing",
];

/**
 * 多词英语占位短语（连续出现的规范化词序列），整体作为单个可选 Group。
 * 例如 "to do"：不能让单个 "to" 或 "do" 各自可选，仅相邻出现 "to" + "do" 时整体可选。
 */
const PLACEHOLDER_PHRASES: readonly (readonly string[])[] = [["to", "do"]];

/** 候选展开默认上限，防止含大量可选节点的长句发生组合爆炸 */
const DEFAULT_MAX_CANDIDATES = 128;

// ---------------------------------------------------------------------------
// 规范化
// ---------------------------------------------------------------------------

/** 将全角 ASCII（！..～）与全角空格转为半角，其余字符保持不变 */
function toHalfWidthChar(ch: string): string {
  if (ch.length !== 1) return ch;
  const code = ch.charCodeAt(0);
  if (code === 0x3000) return " ";
  if (code >= 0xff01 && code <= 0xff5e) {
    return String.fromCharCode(code - 0xfee0);
  }
  return ch;
}

export function isApostrophe(ch: string): boolean {
  return ch === "'" || ch === "‘" || ch === "’" || ch === "\u02bc";
}

function isSyntaxChar(half: string): boolean {
  return half === "(" || half === ")" || half === "/" || half === "=";
}

/** 读取字符串在 `pos` 处的一个完整 Unicode 代码点（正确处理 UTF-16 代理对） */
function readCodePoint(s: string, pos: number): string {
  const cp = s.codePointAt(pos);
  return cp === undefined ? "" : String.fromCodePoint(cp);
}

const COMBINING_MARK = /^\p{Mn}$/u;
const LITERAL_CHAR = /^[\p{L}\p{N}\p{Sm}]\p{Mn}*$/u;
const CJK_OR_KANA_CHAR =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u;

/**
 * 判断规范化后的单个逻辑字符是否属于可匹配字面字符：
 * 覆盖全 Unicode 字母（拉丁变音、希腊、假名、谚文、CJK 扩展区等）、数字与数学符号，
 * 排除作为语法元字符的 `=`。
 */
function isLiteralChar(norm: string): boolean {
  return norm !== "=" && LITERAL_CHAR.test(norm);
}

/**
 * 读取从 `pos` 开始的一个逻辑字符（基础代码点 + 紧随的组合附加符 `\p{Mn}`），
 * 并完成全角转半角与 NFC 组合，同时返回下一 UTF-16 下标。
 */
function readCluster(
  s: string,
  pos: number,
): { raw: string; half: string; norm: string; nextPos: number } {
  const base = readCodePoint(s, pos);
  const baseHalf = toHalfWidthChar(base);
  let nextPos = pos + base.length;
  let raw = base;
  while (nextPos < s.length) {
    const mark = readCodePoint(s, nextPos);
    if (!COMBINING_MARK.test(mark)) break;
    raw += mark;
    nextPos += mark.length;
  }
  const half =
    raw.length === base.length
      ? baseHalf
      : (baseHalf + raw.slice(base.length)).normalize("NFC");
  return { raw, half, norm: half.toLowerCase(), nextPos };
}

function hasSyntaxSymbol(s: string): boolean {
  let i = 0;
  while (i < s.length) {
    const ch = readCodePoint(s, i);
    const half = toHalfWidthChar(ch);
    if (isSyntaxChar(half)) return true;
    if (half === "\\" && i + ch.length < s.length) {
      const next = readCodePoint(s, i + ch.length);
      const nextHalf = toHalfWidthChar(next);
      if (isSyntaxChar(nextHalf) || nextHalf === "\\") return true;
    }
    i += ch.length;
  }
  return false;
}

/**
 * 转义文本中的答案语法元字符（`=`、`/`、`(`、`)`、`\` 及其全角形式），
 * 使其作为独立分支嵌入答案字符串时按字面处理，不触发分支或可选语法。
 */
export function escapeAnswerLiteral(text: string): string {
  let out = "";
  for (const ch of text) {
    const half = toHalfWidthChar(ch);
    if (isSyntaxChar(half) || half === "\\") {
      out += "\\" + ch;
    } else {
      out += ch;
    }
  }
  return out;
}

/** 规范化后的一个逻辑字符及其在原串中的 UTF-16 范围 */
export interface LetterPos {
  norm: string; // 小写半角字母 / 数字 / 数学符号 / Unicode 字母（NFC）
  index: number; // 在原始字符串中的 UTF-16 起始下标
  length: number; // 在原始字符串中占用的 UTF-16 码元长度（代理对或组合音标簇 >= 2）
}

/**
 * 抽取「可匹配字符序列」并保留每个字符在原串中的位置。规范化口径与 matchAnswer 一致：
 * 按 Unicode 代码点遍历、合并组合附加符（NFC）、全角转半角、小写，保留字母/数字/数学符号（排除 `=`），
 * 其余（空格/标点/括号/斜杠/等号/撇号）视为分隔符跳过。
 * diff 用它把归一化比较的结果映射回用户的原始输入（从而保留大小写/空格/标点）。
 */
export function extractLetters(s: string): LetterPos[] {
  const out: LetterPos[] = [];
  let i = 0;
  while (i < s.length) {
    const cluster = readCluster(s, i);
    if (isLiteralChar(cluster.norm)) {
      out.push({ norm: cluster.norm, index: i, length: cluster.nextPos - i });
    }
    i = cluster.nextPos;
  }
  return out;
}

/** 把字符串压缩成纯规范化字符序列，用于逐字符匹配 */
function toLetters(s: string): string {
  return extractLetters(s)
    .map((c) => c.norm)
    .join("");
}

/**
 * 判断答案是否「无特殊语法」——不含括号 ()、斜杠 /、等号 =，也不含占位词/短语
 * (sb / sth / one's / to do …)。这类答案展开后是唯一确定的字符串。
 */
export function isPlainAnswer(answer: string): boolean {
  if (hasSyntaxSymbol(answer)) return false;
  const pattern = parseAnswer(answer);
  return pattern.branches.every((branch) =>
    branch.every((token) => token.kind === "literal"),
  );
}

// ---------------------------------------------------------------------------
// AST 节点类型
// ---------------------------------------------------------------------------

/** 字面量词：同时保存规范化字母序列与保留大小写/撇号的原文词形 */
interface Literal {
  kind: "literal";
  letters: string;
  raw: string;
}

/** 括号组 / 占位词组：内部是若干分支，整体可选 */
interface Group {
  kind: "group";
  branches: Branch[];
  optional: boolean;
}

type Token = Literal | Group;
type Branch = Token[];

/** 顶层（单个 '=' 侧）：外层斜杠分隔的若干非空分支 */
interface AnswerPattern {
  branches: Branch[];
}

// ---------------------------------------------------------------------------
// 解析器
// ---------------------------------------------------------------------------

function collapsePlaceholderPhrases(tokens: Token[]): Token[] {
  const result: Token[] = [];
  let i = 0;
  while (i < tokens.length) {
    let matchedPhrase: readonly string[] | null = null;
    for (const phrase of PLACEHOLDER_PHRASES) {
      if (i + phrase.length > tokens.length) continue;
      let ok = true;
      for (let k = 0; k < phrase.length; k++) {
        const tok = tokens[i + k];
        if (tok.kind !== "literal" || tok.letters !== phrase[k]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        matchedPhrase = phrase;
        break;
      }
    }
    if (matchedPhrase) {
      const slice = tokens.slice(i, i + matchedPhrase.length);
      result.push({ kind: "group", branches: [slice], optional: true });
      i += matchedPhrase.length;
    } else {
      result.push(tokens[i]);
      i++;
    }
  }
  return result;
}

/**
 * 把单个 '=' 侧的答案字符串解析成 AnswerPattern。
 * 解析时保留原词大小写与撇号（存入 Literal.raw），以便展开候选时还原自然文本。
 */
function parseAnswer(raw: string): AnswerPattern {
  let pos = 0;

  function peekHalf(): string {
    return pos < raw.length ? toHalfWidthChar(readCodePoint(raw, pos)) : "";
  }

  function consumeEscapedSyntax(): boolean {
    if (pos >= raw.length) return false;
    const ch = readCodePoint(raw, pos);
    if (toHalfWidthChar(ch) !== "\\") return false;
    const nextPos = pos + ch.length;
    if (nextPos >= raw.length) return false;
    const next = readCodePoint(raw, nextPos);
    const nextHalf = toHalfWidthChar(next);
    if (isSyntaxChar(nextHalf) || nextHalf === "\\") {
      pos = nextPos + next.length;
      return true;
    }
    return false;
  }

  function parseTopLevel(): AnswerPattern {
    const branches: Branch[] = [];
    const first = parseBranch(false);
    if (first.length > 0) branches.push(first);
    while (pos < raw.length && peekHalf() === "/") {
      pos += readCodePoint(raw, pos).length; // 跳过 /
      const next = parseBranch(false);
      if (next.length > 0) branches.push(next);
    }
    return { branches };
  }

  function parseBranch(insideGroup: boolean): Branch {
    const tokens: Token[] = [];
    while (pos < raw.length) {
      if (consumeEscapedSyntax()) {
        continue;
      }
      const cluster = readCluster(raw, pos);
      if (cluster.half === "(") {
        const group = parseGroup();
        if (group.branches.length > 0) tokens.push(group);
      } else if (
        cluster.half === "/" ||
        (insideGroup && cluster.half === ")")
      ) {
        break;
      } else if (isLiteralChar(cluster.norm)) {
        tokens.push(parseWord(insideGroup));
      } else {
        pos = cluster.nextPos; // 跳过空格/标点/孤立撇号/多余右括号
      }
    }
    return collapsePlaceholderPhrases(tokens);
  }

  function parseGroup(): Group {
    pos += readCodePoint(raw, pos).length; // 跳过 (
    const branches: Branch[] = [];
    const first = parseBranch(true);
    if (first.length > 0) branches.push(first);
    while (pos < raw.length && peekHalf() === "/") {
      pos += readCodePoint(raw, pos).length; // 跳过 /
      const next = parseBranch(true);
      if (next.length > 0) branches.push(next);
    }
    if (pos < raw.length && peekHalf() === ")") {
      pos += readCodePoint(raw, pos).length; // 跳过 )
    }
    return { kind: "group", branches, optional: true };
  }

  /**
   * 解析一个连续的词（遇到空格、标点、括号、斜杠、转义语法符停止；词内撇号归入 raw 但不进 letters）。
   * 单词级占位词（sb / sth / one's 等）转为可选 Group。
   */
  function parseWord(insideGroup: boolean): Literal | Group {
    let letters = "";
    let wordRaw = "";
    while (pos < raw.length) {
      if (consumeEscapedSyntax()) {
        break;
      }
      const cluster = readCluster(raw, pos);
      if (cluster.half === "(" || cluster.half === "/") break;
      if (insideGroup && cluster.half === ")") break;
      if (isLiteralChar(cluster.norm)) {
        letters += cluster.norm;
        wordRaw += cluster.half;
        pos = cluster.nextPos;
      } else if (isApostrophe(cluster.half)) {
        // 撇号不切断单词（让 one's → ones、sb's → sbs、can't → cant）
        wordRaw += cluster.raw;
        pos = cluster.nextPos;
      } else {
        // 空格/标点：结束当前词
        pos = cluster.nextPos;
        break;
      }
    }
    // 去掉词尾残留的孤立撇号（保留词内撇号如 one's / can't）
    let rawEnd = wordRaw.length;
    while (rawEnd > 0 && isApostrophe(wordRaw[rawEnd - 1])) rawEnd--;
    const cleanedRaw = wordRaw.slice(0, rawEnd);
    const literal: Literal = {
      kind: "literal",
      letters,
      raw: cleanedRaw.length > 0 ? cleanedRaw : letters,
    };
    if (PLACEHOLDER_WORDS.includes(letters)) {
      return { kind: "group", branches: [[literal]], optional: true };
    }
    return literal;
  }

  return parseTopLevel();
}

/** 按顶层未转义 '=' 拆分答案（同时兼容全角 '＝'，跳过 `\` 转义序列，不破坏原串大小写） */
function splitByEquals(answer: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let i = 0;
  while (i < answer.length) {
    const ch = readCodePoint(answer, i);
    const half = toHalfWidthChar(ch);
    if (half === "\\" && i + ch.length < answer.length) {
      const next = readCodePoint(answer, i + ch.length);
      const nextHalf = toHalfWidthChar(next);
      if (isSyntaxChar(nextHalf) || nextHalf === "\\") {
        i += ch.length + next.length;
        continue;
      }
    }
    if (half === "=") {
      parts.push(answer.slice(start, i));
      start = i + ch.length;
    }
    i += ch.length;
  }
  parts.push(answer.slice(start));
  return parts;
}

// ---------------------------------------------------------------------------
// 完整回溯匹配器
// ---------------------------------------------------------------------------

/** 返回从 pos 开始匹配单个 Token 后所有可达的新位置（去重） */
function matchTokenPositions(
  token: Token,
  input: string,
  pos: number,
): number[] {
  if (token.kind === "literal") {
    if (token.letters.length === 0) return [pos];
    return input.startsWith(token.letters, pos)
      ? [pos + token.letters.length]
      : [];
  }
  const results = new Set<number>();
  for (const branch of token.branches) {
    for (const nextPos of matchBranchPositions(branch, input, pos)) {
      results.add(nextPos);
    }
  }
  if (token.optional) {
    results.add(pos);
  }
  return Array.from(results);
}

/** 返回从 pos 开始完整匹配一个 Branch 后所有可达的新位置（去重） */
function matchBranchPositions(
  branch: Branch,
  input: string,
  pos: number,
): number[] {
  let positions = new Set<number>([pos]);
  for (const token of branch) {
    const next = new Set<number>();
    for (const p of positions) {
      for (const np of matchTokenPositions(token, input, p)) {
        next.add(np);
      }
    }
    positions = next;
    if (positions.size === 0) return [];
  }
  return Array.from(positions);
}

/**
 * 顶层外层分支匹配（支持完整回溯与前后缀共享）。
 *
 * 规则：
 *   1. 可从任意分支 i 的 tokenIdx = 0 开始。
 *   2. 在分支 i 尚未走完（t < branch.length - 1）时，若已有字符消耗（p > entryPos），
 *      可跳转到后续分支 j > i 的 tokenIdx = 0（共享前缀，如 "the attitude" + "towards"）。
 *   3. 走完分支 i 后，若已消耗输入：
 *      - 恰好耗尽（p === input.length）→ 成功；
 *      - 尚有剩余（p < input.length）→ 可跳转到后续分支 j > i 的 tokenIdx = 1..len-1
 *        （共享后缀，如 "draw" + "a conclusion"、"the attitude to" + "sth"）。
 *   4. 跳转进入的分支必须实际消耗至少 1 个字符（p > entryPos）才能算成功或继续跳转。
 */
function matchPattern(pattern: AnswerPattern, input: string): boolean {
  const { branches } = pattern;
  if (branches.length === 0) return false;

  const failedMemo = new Set<string>();

  function search(
    branchIdx: number,
    startTokenIdx: number,
    entryPos: number,
    mustConsume: boolean,
  ): boolean {
    const memoKey = `${branchIdx}:${startTokenIdx}:${entryPos}:${mustConsume ? 1 : 0}`;
    if (failedMemo.has(memoKey)) return false;

    const branch = branches[branchIdx];
    let positions = new Set<number>([entryPos]);

    for (let t = startTokenIdx; t < branch.length; t++) {
      const next = new Set<number>();
      for (const p of positions) {
        for (const np of matchTokenPositions(branch[t], input, p)) {
          next.add(np);
        }
      }
      positions = next;
      if (positions.size === 0) break;

      // 尚未走完当前分支：允许在已消耗的 token 边界处，跳到后续分支的 tokenIdx = 0（共享前缀）
      if (t < branch.length - 1 && branchIdx + 1 < branches.length) {
        for (const p of positions) {
          if (p <= entryPos) continue;
          for (let j = branchIdx + 1; j < branches.length; j++) {
            if (search(j, 0, p, true)) return true;
          }
        }
      }
    }

    // 走完当前分支：检查是否成功耗尽或借用后续分支后缀
    for (const p of positions) {
      if (mustConsume && p <= entryPos) continue;
      if (p === input.length) return true;
      if (p > entryPos && branchIdx + 1 < branches.length) {
        for (let j = branchIdx + 1; j < branches.length; j++) {
          for (let tokIdx = 1; tokIdx < branches[j].length; tokIdx++) {
            if (search(j, tokIdx, p, true)) return true;
          }
        }
      }
    }

    failedMemo.add(memoKey);
    return false;
  }

  for (let i = 0; i < branches.length; i++) {
    if (search(i, 0, 0, false)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 候选答案展开（供 diff 高亮选出最贴近用户输入的合法写法）
// ---------------------------------------------------------------------------

/** 取字符串的最后一个 Unicode 代码点（正确处理代理对） */
function lastCodePoint(s: string): string {
  if (s.length === 0) return "";
  const last = s.charCodeAt(s.length - 1);
  if (last >= 0xdc00 && last <= 0xdfff && s.length >= 2) {
    const prev = s.charCodeAt(s.length - 2);
    if (prev >= 0xd800 && prev <= 0xdbff) {
      return s.slice(s.length - 2);
    }
  }
  return s[s.length - 1];
}

/** 将词列表拼成自然可读字符串：英文/数字词间补空格，相邻汉字/假名之间不插空格 */
function joinRawWords(words: string[]): string {
  if (words.length === 0) return "";
  let out = words[0];
  for (let i = 1; i < words.length; i++) {
    const prev = lastCodePoint(out);
    const next = readCodePoint(words[i], 0);
    if (CJK_OR_KANA_CHAR.test(prev) && CJK_OR_KANA_CHAR.test(next)) {
      out += words[i];
    } else {
      out += " " + words[i];
    }
  }
  return out;
}

/** 仅展开一条不含可选跳过的代表路径（preferOptional=false 表示全部跳过可选组） */
function expandBranchRepresentative(
  branch: Branch,
  preferOptional: boolean,
): string[] {
  const words: string[] = [];
  for (const token of branch) {
    if (token.kind === "literal") {
      if (token.letters.length > 0) words.push(token.raw);
    } else {
      if (token.optional && !preferOptional) continue;
      if (token.branches.length > 0) {
        words.push(
          ...expandBranchRepresentative(token.branches[0], preferOptional),
        );
      }
    }
  }
  return words;
}

/** 展开单个 Token 序列为所有词列表组合（带上限保护） */
function expandTokenSequence(tokens: Token[], limit: number): string[][] {
  let acc: string[][] = [[]];
  for (const token of tokens) {
    if (token.kind === "literal") {
      if (token.letters.length === 0) continue;
      for (const seq of acc) seq.push(token.raw);
      continue;
    }

    // Group：先收集该组自身的所有展开选项（可选空选项放前面，优先保留简洁写法）
    const options: string[][] = [];
    if (token.optional) options.push([]);
    for (const subBranch of token.branches) {
      const subExpanded = expandTokenSequence(subBranch, limit);
      for (const sub of subExpanded) {
        options.push(sub);
        if (options.length >= limit) break;
      }
      if (options.length >= limit) break;
    }

    const next: string[][] = [];
    for (const prefix of acc) {
      for (const opt of options) {
        next.push(opt.length === 0 ? prefix.slice() : prefix.concat(opt));
        if (next.length >= limit) break;
      }
      if (next.length >= limit) break;
    }
    acc = next;
  }
  return acc;
}

/**
 * 按与 matchPattern 完全同构的外层斜杠规则，枚举所有合法 Token 路径。
 * 同样遵守「未走完跳 B_j[0]，走完跳 B_j[1..]」以及「跳转片段必须非空」的不变量。
 */
function collectOuterTokenPaths(
  branches: Branch[],
  maxPaths: number,
): Token[][] {
  const paths: Token[][] = [];

  function walk(
    branchIdx: number,
    startTokenIdx: number,
    prefix: Token[],
  ): void {
    if (paths.length >= maxPaths) return;
    const branch = branches[branchIdx];

    // 1. 完整走完当前分支
    const fullPath = prefix.concat(branch.slice(startTokenIdx));
    paths.push(fullPath);

    // 2. 未走完当前分支即跳转（共享前缀 → 跳后续分支 tokenIdx = 0）
    if (branchIdx + 1 < branches.length) {
      for (let t = startTokenIdx; t < branch.length - 1; t++) {
        const partial = prefix.concat(branch.slice(startTokenIdx, t + 1));
        for (let j = branchIdx + 1; j < branches.length; j++) {
          walk(j, 0, partial);
          if (paths.length >= maxPaths) return;
        }
      }
    }

    // 3. 走完当前分支后借用后续分支后缀（共享后缀 → 跳后续分支 tokenIdx = 1..len-1）
    if (branchIdx + 1 < branches.length) {
      for (let j = branchIdx + 1; j < branches.length; j++) {
        for (let tokIdx = 1; tokIdx < branches[j].length; tokIdx++) {
          walk(j, tokIdx, fullPath);
          if (paths.length >= maxPaths) return;
        }
      }
    }
  }

  for (let i = 0; i < branches.length; i++) {
    walk(i, 0, []);
    if (paths.length >= maxPaths) break;
  }

  return paths;
}

/**
 * 将答案模式展开为去重后的可读合法候选列表（用于 diff 高亮选出最贴近用户输入的写法）。
 *
 * - 纯文本答案直接返回 `[answer]`（保留原始空格与标点）。
 * - 带特殊语法（`/`、`()`、`=`、占位词）的答案按与 `matchAnswer` 相同的语义展开，
 *   并经 `matchPattern` 校验合法性（保证每个候选都能通过判分），同时通过 `maxCandidates`
 *   防止长句组合爆炸，保底包含「全省可选 / 全留可选」代表候选。
 */
export function expandAnswerCandidates(
  answer: string,
  maxCandidates: number = DEFAULT_MAX_CANDIDATES,
): string[] {
  if (isPlainAnswer(answer)) {
    return extractLetters(answer).length > 0 ? [answer] : [];
  }

  const seenNorm = new Set<string>();
  const candidates: string[] = [];

  const addCandidate = (text: string, pattern: AnswerPattern): void => {
    if (candidates.length >= maxCandidates) return;
    const norm = toLetters(text);
    if (norm.length === 0 || seenNorm.has(norm)) return;
    if (!matchPattern(pattern, norm)) return;
    seenNorm.add(norm);
    candidates.push(text);
  };

  const parts = splitByEquals(answer);
  const patterns = parts.map((p) => parseAnswer(p));

  // 先收集每条外层路径的保底代表候选（全省略可选 / 全保留可选），防止截断丢失极端写法
  const allEntries: Array<{ pattern: AnswerPattern; tokens: Token[] }> = [];
  for (const pattern of patterns) {
    const tokenPaths = collectOuterTokenPaths(pattern.branches, maxCandidates);
    for (const tokens of tokenPaths) {
      allEntries.push({ pattern, tokens });
      addCandidate(
        joinRawWords(expandBranchRepresentative(tokens, false)),
        pattern,
      );
      addCandidate(
        joinRawWords(expandBranchRepresentative(tokens, true)),
        pattern,
      );
    }
  }

  // 再完整展开每条路径的所有组合直到上限
  for (const { pattern, tokens } of allEntries) {
    if (candidates.length >= maxCandidates) break;
    const remaining = maxCandidates - candidates.length + 16;
    const expanded = expandTokenSequence(tokens, remaining);
    for (const words of expanded) {
      addCandidate(joinRawWords(words), pattern);
      if (candidates.length >= maxCandidates) break;
    }
  }

  return candidates;
}

// ---------------------------------------------------------------------------
// 公共 API
// ---------------------------------------------------------------------------

/**
 * 判断用户输入是否匹配答案模式。
 *
 * @param answer 答案字符串，支持 `=` 分支、`/` 分支、`(xxx)` 可选、常见占位词、全角符号
 * @param userInput 用户原始输入
 */
export function matchAnswer(answer: string, userInput: string): boolean {
  const input = toLetters(userInput);
  if (input.length === 0) return false;
  return splitByEquals(answer).some((answerBranch) =>
    matchPattern(parseAnswer(answerBranch), input),
  );
}
