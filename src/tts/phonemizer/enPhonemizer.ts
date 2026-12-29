/**
 * 纯 TypeScript 英文音素前端（适配 oddadmix/tiny-voca-english 与 micro-voca-english）。
 *
 * 直接消费模型仓库中的 `phonemizer/lexicon.tsv`（约 13 万条 CMUdict 词条）与
 * `onnx/model.json` 的 `symbols` 词表，无需在浏览器中加载 Pyodide / Python 运行时
 * （省去约 20 MB 体积与数秒冷启动开销）。
 *
 * 词典未收录的生词按以下优先级回退：
 * 1. 连字符拆分 / 常见后缀剥离（-s/-es/-ed/-ing/-ly）；
 * 2. 短全大写缩略词逐字母拼读（如 API / URL）；
 * 3. 轻量化英文拼读规则（G2P）映射到 `model.json` 合法音素表。
 */

export interface PhonemeChunk {
  ids: number[];
  stress: number[];
}

const PRIMARY_STRESS_MARK = "ˈ";
const SECONDARY_STRESS_MARK = "ˌ";

const LETTER_WORDS: Record<string, string> = {
  a: "ˈeɪ",
  b: "b ˈiː",
  c: "s ˈiː",
  d: "d ˈiː",
  e: "ˈiː",
  f: "ˈɛ f",
  g: "dʒ ˈiː",
  h: "ˈeɪ tʃ",
  i: "ˈaɪ",
  j: "dʒ ˈeɪ",
  k: "k ˈeɪ",
  l: "ˈɛ l",
  m: "ˈɛ m",
  n: "ˈɛ n",
  o: "ˈoʊ",
  p: "p ˈiː",
  q: "k j ˈuː",
  r: "ˈɑːɹ",
  s: "ˈɛ s",
  t: "t ˈiː",
  u: "j ˈuː",
  v: "v ˈiː",
  w: "d ˈʌ b əl j uː",
  x: "ˈɛ k s",
  y: "w ˈaɪ",
  z: "z ˈiː",
};

const ONES = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];

const TENS = [
  "",
  "",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
];

function integerToWords(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 20) return ONES[n];
  if (n < 100) {
    const t = Math.floor(n / 10);
    const r = n % 10;
    return r === 0 ? TENS[t] : `${TENS[t]} ${ONES[r]}`;
  }
  if (n < 1000) {
    const h = Math.floor(n / 100);
    const r = n % 100;
    return r === 0
      ? `${ONES[h]} hundred`
      : `${ONES[h]} hundred ${integerToWords(r)}`;
  }
  if (n < 1_000_000) {
    const th = Math.floor(n / 1000);
    const r = n % 1000;
    return r === 0
      ? `${integerToWords(th)} thousand`
      : `${integerToWords(th)} thousand ${integerToWords(r)}`;
  }
  return String(n)
    .split("")
    .map((d) => ONES[Number(d)] ?? d)
    .join(" ");
}

function normalizeNumbers(text: string): string {
  return (
    text
      // 百分比：50% -> 50 percent
      .replace(/(\d+(?:\.\d+)?)%/g, "$1 percent")
      // 常见货币：$12.50 -> 12 point 50 dollars
      .replace(/\$(\d+(?:\.\d+)?)/g, "$1 dollars")
      // 小数：3.14 -> three point one four
      .replace(/\b(\d+)\.(\d+)\b/g, (_m, intPart: string, fracPart: string) => {
        const left = integerToWords(Number(intPart));
        const right = fracPart
          .split("")
          .map((d) => ONES[Number(d)] ?? d)
          .join(" ");
        return `${left} point ${right}`;
      })
      // 序数：1st / 2nd / 3rd / 4th
      .replace(/\b(\d+)(st|nd|rd|th)\b/gi, (_m, numStr: string) => {
        const n = Number(numStr);
        if (n === 1) return "first";
        if (n === 2) return "second";
        if (n === 3) return "third";
        if (n === 5) return "fifth";
        if (n === 8) return "eighth";
        if (n === 9) return "ninth";
        if (n === 12) return "twelfth";
        const base = integerToWords(n);
        if (base.endsWith("y")) return `${base.slice(0, -1)}ieth`;
        return `${base}th`;
      })
      // 整数：1995 / 42
      .replace(/\b(\d+)\b/g, (_m, numStr: string) => {
        const n = Number(numStr);
        if (n >= 1900 && n <= 2099 && numStr.length === 4) {
          const hi = Math.floor(n / 100);
          const lo = n % 100;
          if (lo === 0) return `${integerToWords(hi)} hundred`;
          if (lo < 10) return `${integerToWords(hi)} oh ${ONES[lo]}`;
          return `${integerToWords(hi)} ${integerToWords(lo)}`;
        }
        return integerToWords(n);
      })
  );
}

const ABBREVIATIONS =
  /(?:\b(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|no|inc|ltd|co|e\.g|i\.e|a\.m|p\.m)|\b[A-Z])\.$/i;

/**
 * 将长文本切分为自然句（避免在称谓、缩写或小数点处误切）。
 */
export function splitEnglishSentences(text: string): string[] {
  const parts: string[] = [];
  let current = "";
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];

  for (const piece of cleaned.split(
    /(?<=[.!?…]["')\]]?)\s+(?=["'(\[]?[A-Z0-9])/,
  )) {
    current = current ? `${current} ${piece}` : piece;
    if (!ABBREVIATIONS.test(current)) {
      parts.push(current);
      current = "";
    }
  }
  if (current) parts.push(current);
  return parts.filter((part) => /[\p{L}\p{N}]/u.test(part));
}

/**
 * 无句末标点时补一个句号，让模型自然降调收尾而非突兀截断。
 */
export function ensureSentenceEnd(text: string): string {
  const body = text.replace(/\s+$/, "");
  if (!body) return text;
  const last = body.split(/\s+/).pop() ?? "";
  const marked = /[\p{L}\p{N}]/u.test(last)
    ? /[.!?…,;:]["'”’)\]»]*$/.test(last)
    : /[.!?…]/.test(last) || /^[,;:]$/.test(last);
  return marked ? text : `${body}.`;
}

/** 轻量规则 G2P 兜底：将未收录英文词映射为合法的 `tiny-voca` IPA 音素序列。 */
function ruleBasedG2P(word: string): string {
  const lower = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!lower) return "";
  const out: string[] = [];
  let i = 0;

  while (i < lower.length) {
    const rest = lower.slice(i);
    // 常见多字母组合
    if (rest.startsWith("tion") || rest.startsWith("sion")) {
      out.push("ʃ", "ə", "n");
      i += 4;
      continue;
    }
    if (rest.startsWith("igh")) {
      out.push("aɪ");
      i += 3;
      continue;
    }
    if (rest.startsWith("tch")) {
      out.push("tʃ");
      i += 3;
      continue;
    }
    if (rest.startsWith("ch")) {
      out.push("tʃ");
      i += 2;
      continue;
    }
    if (rest.startsWith("sh")) {
      out.push("ʃ");
      i += 2;
      continue;
    }
    if (rest.startsWith("th")) {
      out.push("θ");
      i += 2;
      continue;
    }
    if (rest.startsWith("ph")) {
      out.push("f");
      i += 2;
      continue;
    }
    if (rest.startsWith("wh")) {
      out.push("w");
      i += 2;
      continue;
    }
    if (rest.startsWith("ng")) {
      out.push("ŋ");
      i += 2;
      continue;
    }
    if (rest.startsWith("ck")) {
      out.push("k");
      i += 2;
      continue;
    }
    if (rest.startsWith("qu")) {
      out.push("k", "w");
      i += 2;
      continue;
    }
    if (rest.startsWith("ee") || rest.startsWith("ea")) {
      out.push("iː");
      i += 2;
      continue;
    }
    if (rest.startsWith("oo")) {
      out.push("uː");
      i += 2;
      continue;
    }
    if (rest.startsWith("ai") || rest.startsWith("ay")) {
      out.push("eɪ");
      i += 2;
      continue;
    }
    if (rest.startsWith("oa")) {
      out.push("oʊ");
      i += 2;
      continue;
    }
    if (rest.startsWith("ou") || rest.startsWith("ow")) {
      out.push("aʊ");
      i += 2;
      continue;
    }
    if (rest.startsWith("oi") || rest.startsWith("oy")) {
      out.push("ɔɪ");
      i += 2;
      continue;
    }
    if (rest.startsWith("ar")) {
      out.push("ɑːɹ");
      i += 2;
      continue;
    }
    if (
      rest.startsWith("er") ||
      rest.startsWith("ir") ||
      rest.startsWith("ur")
    ) {
      out.push("ɚ");
      i += 2;
      continue;
    }
    if (rest.startsWith("or")) {
      out.push("ɔːɹ");
      i += 2;
      continue;
    }

    const ch = lower[i];
    // 词尾不发音的 e
    if (ch === "e" && i === lower.length - 1 && lower.length > 2) {
      i += 1;
      continue;
    }

    switch (ch) {
      case "a":
        out.push("æ");
        break;
      case "b":
        out.push("b");
        break;
      case "c": {
        const next = lower[i + 1];
        out.push(next === "e" || next === "i" || next === "y" ? "s" : "k");
        break;
      }
      case "d":
        out.push("d");
        break;
      case "e":
        out.push("ɛ");
        break;
      case "f":
        out.push("f");
        break;
      case "g":
        out.push("ɡ");
        break;
      case "h":
        out.push("h");
        break;
      case "i":
        out.push("ɪ");
        break;
      case "j":
        out.push("dʒ");
        break;
      case "k":
        out.push("k");
        break;
      case "l":
        out.push("l");
        break;
      case "m":
        out.push("m");
        break;
      case "n":
        out.push("n");
        break;
      case "o":
        out.push("ɑː");
        break;
      case "p":
        out.push("p");
        break;
      case "q":
        out.push("k");
        break;
      case "r":
        out.push("ɹ");
        break;
      case "s":
        out.push("s");
        break;
      case "t":
        out.push("t");
        break;
      case "u":
        out.push("ʌ");
        break;
      case "v":
        out.push("v");
        break;
      case "w":
        out.push("w");
        break;
      case "x":
        out.push("k", "s");
        break;
      case "y":
        out.push(i === 0 ? "j" : "i");
        break;
      case "z":
        out.push("z");
        break;
      default:
        break;
    }
    i += 1;
  }

  // 给第一个元音补上主重音，避免生词完全无重音发平
  const firstVowelIdx = out.findIndex((p) => /^[æɛɪʌiɑɔʊuɜeaoəɚɐᵻ]/.test(p));
  if (firstVowelIdx >= 0) {
    out[firstVowelIdx] = `${PRIMARY_STRESS_MARK}${out[firstVowelIdx]}`;
  }
  return out.join(" ");
}

export class EnglishPhonemizer {
  private readonly symbolToId = new Map<string, number>();
  private readonly lexicon = new Map<string, string>();
  private readonly bosId: number;
  private readonly eosId: number;
  private readonly spId: number;

  constructor(symbols: readonly string[], lexiconTsv: string) {
    symbols.forEach((sym, idx) => {
      this.symbolToId.set(sym, idx);
    });
    this.bosId = this.symbolToId.get("<bos>") ?? 1;
    this.eosId = this.symbolToId.get("<eos>") ?? 2;
    this.spId = this.symbolToId.get("<sp>") ?? 3;

    const lines = lexiconTsv.split(/\r?\n/);
    for (const line of lines) {
      if (!line) continue;
      const tab = line.indexOf("\t");
      if (tab <= 0) continue;
      const word = line.slice(0, tab).trim().toLowerCase();
      const phones = line.slice(tab + 1).trim();
      if (word && phones && !this.lexicon.has(word)) {
        this.lexicon.set(word, phones);
      }
    }
  }

  private lookupWord(rawWord: string): string {
    const cleaned = rawWord.replace(/[’‘]/g, "'");
    const lower = cleaned.toLowerCase();
    const direct = this.lexicon.get(lower);
    if (direct) return direct;

    // 去除首尾撇号再查
    const trimmed = lower.replace(/^'+|'+$/g, "");
    if (trimmed !== lower) {
      const hit = this.lexicon.get(trimmed);
      if (hit) return hit;
    }

    // 短全大写缩略词（如 API / HTTP / SQL）逐字母拼读
    if (/^[A-Z]{2,4}$/.test(cleaned)) {
      return cleaned
        .toLowerCase()
        .split("")
        .map((c) => LETTER_WORDS[c] ?? "")
        .filter(Boolean)
        .join(" ");
    }

    // 常见所有格 / 复数 / 过去式 / 进行时后缀回退
    if (trimmed.endsWith("'s") && trimmed.length > 2) {
      const base = this.lexicon.get(trimmed.slice(0, -2));
      if (base) return `${base} z`;
    }
    if (trimmed.endsWith("s") && trimmed.length > 3) {
      const base = this.lexicon.get(trimmed.slice(0, -1));
      if (base) return `${base} z`;
    }
    if (trimmed.endsWith("es") && trimmed.length > 4) {
      const base = this.lexicon.get(trimmed.slice(0, -2));
      if (base) return `${base} ɪ z`;
    }
    if (trimmed.endsWith("ed") && trimmed.length > 4) {
      const base =
        this.lexicon.get(trimmed.slice(0, -2)) ??
        this.lexicon.get(trimmed.slice(0, -1));
      if (base) return `${base} d`;
    }
    if (trimmed.endsWith("ing") && trimmed.length > 5) {
      const base =
        this.lexicon.get(trimmed.slice(0, -3)) ??
        this.lexicon.get(`${trimmed.slice(0, -3)}e`);
      if (base) return `${base} ɪ ŋ`;
    }
    if (trimmed.endsWith("ly") && trimmed.length > 4) {
      const base = this.lexicon.get(trimmed.slice(0, -2));
      if (base) return `${base} l i`;
    }

    return ruleBasedG2P(trimmed);
  }

  private pushPhonemeString(
    phonemeStr: string,
    ids: number[],
    stress: number[],
  ): boolean {
    let added = false;
    for (const rawToken of phonemeStr.split(/\s+/)) {
      if (!rawToken) continue;
      let s = 0;
      let sym = rawToken;
      if (sym.startsWith(PRIMARY_STRESS_MARK)) {
        s = 1;
        sym = sym.slice(1);
      } else if (sym.startsWith(SECONDARY_STRESS_MARK)) {
        s = 2;
        sym = sym.slice(1);
      }
      const id = this.symbolToId.get(sym);
      if (id !== undefined) {
        ids.push(id);
        stress.push(s);
        added = true;
      }
    }
    return added;
  }

  /** 将单个英文句子转为模型可直接消费的 `tokens` + `stress` 序列。 */
  phonemizeSentence(sentence: string): PhonemeChunk | null {
    const normalized = normalizeNumbers(
      sentence
        .replace(/[“”]/g, '"')
        .replace(/[‘’]/g, "'")
        .replace(/--+/g, "—")
        .replace(/\.\.\./g, "…"),
    );

    // 拆出单词（含词内撇号）与标点符号
    const tokens =
      normalized.match(/[A-Za-z]+(?:'[A-Za-z]+)*|[,.?!;:"()—…]/g) ?? [];
    if (tokens.length === 0) return null;

    const ids: number[] = [this.bosId];
    const stress: number[] = [0];
    let hasWord = false;
    let needsSpace = false;

    for (const token of tokens) {
      if (/^[A-Za-z]/.test(token)) {
        const phoneStr = this.lookupWord(token);
        if (!phoneStr) continue;
        if (needsSpace) {
          ids.push(this.spId);
          stress.push(0);
        }
        if (this.pushPhonemeString(phoneStr, ids, stress)) {
          hasWord = true;
          needsSpace = true;
        }
      } else {
        const punctId = this.symbolToId.get(token);
        if (punctId !== undefined) {
          ids.push(punctId);
          stress.push(0);
          needsSpace = token !== "(" && token !== '"';
        }
      }
    }

    if (!hasWord) return null;
    ids.push(this.eosId);
    stress.push(0);
    return { ids, stress };
  }

  /**
   * 将任意英文文本切分为不超过 `maxTokens` 的音素分段。
   */
  phonemizeText(text: string, maxTokens = 512): PhonemeChunk[] {
    const limit = Math.max(32, maxTokens - 12);
    const sentences = splitEnglishSentences(ensureSentenceEnd(text));
    const result: PhonemeChunk[] = [];

    const fit = (piece: string): void => {
      const chunk = this.phonemizeSentence(piece);
      if (!chunk) return;
      if (chunk.ids.length <= limit) {
        result.push(chunk);
        return;
      }
      const clauses = piece.split(/(?<=[,;:—])\s+/);
      if (clauses.length > 1) {
        for (const clause of clauses) fit(clause);
        return;
      }
      const words = piece.split(/\s+/);
      if (words.length < 2) {
        // 极端单长词截断到上限
        result.push({
          ids: [...chunk.ids.slice(0, limit - 1), this.eosId],
          stress: [...chunk.stress.slice(0, limit - 1), 0],
        });
        return;
      }
      const half = Math.ceil(words.length / 2);
      fit(words.slice(0, half).join(" "));
      fit(words.slice(half).join(" "));
    };

    for (const s of sentences) {
      fit(s);
    }
    return result;
  }
}
