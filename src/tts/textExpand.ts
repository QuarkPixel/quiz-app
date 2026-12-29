import type { TtsLanguage } from "@/types";

/**
 * 朗读文本符号与词典缩写展开映射表。
 *
 * 与 `src/features/quiz/answerMatcher.ts` 中的英语占位词定义保持对齐：
 * - 英文：将词典常见缩写（如 `sb.`、`sth.`、`sp.`）与符号（`/`、`=`）展开为可自然朗读的单词；
 * - 中文：将 `/` 与 `=`（含全角形式）展开为「或」「等于」。
 */

const ENGLISH_SYMBOL_RULES: ReadonlyArray<
  readonly [pattern: RegExp, replacement: string]
> = [
  // 在两个词之间的 `/` 展开为 `, or `：逗号提供短停顿，避免轻量端侧英文模型吞掉弱读的 `or`
  [/(?<=\S)\s*,?\s*[/／]+\s*(?=\S)/g, ", or "],
  [/\s*[/／]+\s*/g, " or "],
  [/\s*[=＝]+\s*/g, " equals "],
];

const CHINESE_SYMBOL_RULES: ReadonlyArray<
  readonly [pattern: RegExp, replacement: string]
> = [
  [/\s*[/／]+\s*/g, "或"],
  [/\s*[=＝]+\s*/g, "等于"],
];

export const SPEECH_ABBREVIATION_RULES: ReadonlyArray<
  readonly [pattern: RegExp, replacement: string]
> = [
  // 所有格优先于普通形态匹配（sb.'s / sb's -> somebody's）
  [/\bsb\.?['’]s\b/gi, "somebody's"],
  [/\bsb\.(?=\s|$|[,;:!?)])/gi, "somebody"],
  [/\bsb\b/gi, "somebody"],
  [/\bsth\.(?=\s|$|[,;:!?)])/gi, "something"],
  [/\bsth\b/gi, "something"],
  [/\bsp\.(?=\s|$|[,;:!?)])/gi, "someplace"],
  [/\bsp\b/gi, "someplace"],
  // 常见学术与例句缩写
  [/\be\.g\.(?=\s|$|[,;:!?)])/gi, "for example"],
  [/\bi\.e\.(?=\s|$|[,;:!?)])/gi, "that is"],
  [/\betc\.(?=\s|$|[,;:!?)])/gi, "et cetera"],
  [/\bvs\.(?=\s|$)/gi, "versus"],
];

/** 将英文文本中的常见符号（`/`、`=`）与词典占位缩写展开为完整拼写。 */
export function expandEnglishSpeechAbbreviations(text: string): string {
  let out = text;
  // 先展开 `/`、`=`，保证类似 `sb./sth.` 在后续缩写规则里拥有空格边界
  for (const [pattern, replacement] of ENGLISH_SYMBOL_RULES) {
    out = out.replace(pattern, replacement);
  }
  for (const [pattern, replacement] of SPEECH_ABBREVIATION_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out.replace(/\s{2,}/g, " ").trim();
}

/** 按目标朗读语言展开符号与缩写（英文含词典缩写与 `/`、`=`；中文展开 `/`、`=`）。 */
export function expandSpeechText(text: string, language: TtsLanguage): string {
  if (language === "en") {
    return expandEnglishSpeechAbbreviations(text);
  }
  let out = text;
  for (const [pattern, replacement] of CHINESE_SYMBOL_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out.replace(/\s{2,}/g, " ").trim();
}
