/**
 * 英文朗读缩写展开映射表。
 *
 * 与 `src/features/quiz/answerMatcher.ts` 中的英语占位词定义保持对齐，
 * 将词典/背诵题库里常见的缩写（如 `sb.`、`sth.`、`sp.`）展开为完整单词，
 * 避免语音合成模型误读为逐字母拼读或乱音。
 */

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

/** 将英文文本中的常见词典占位缩写展开为完整拼写。 */
export function expandEnglishSpeechAbbreviations(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SPEECH_ABBREVIATION_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out.replace(/\s{2,}/g, " ").trim();
}
