import { Marked, type Token } from "marked";

/**
 * 面向中文 Markdown 解析的共享基础设施（供 `richText.ts` 与 `docMarkdown.ts` 复用）。
 *
 * 仅收敛词法器配置、实体解码、中文无空格加粗/斜体扩展与换行拆节点逻辑；
 * 各自的节点白名单与渲染语义留在调用方维护。
 */

const HTML_ENTITY_MAP: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&#x27;": "'",
};

/** 还原 `marked` 词法器转义的 HTML 实体（Svelte `{text}` 会自行安全转义）。 */
export function decodeEntities(text: string): string {
  return text.replace(
    /&(?:amp|lt|gt|quot|#39|#x27);/g,
    (entity) => HTML_ENTITY_MAP[entity] ?? entity,
  );
}

/**
 * 面向中文与中文标点的 `**加粗**` / `*斜体*` 扩展：
 * 绕开 CommonMark 对全角标点（如 `这是**“重点”**内容`）的左右翼限制，
 * 使中文词句及标点旁无需额外加空格即可正常解析。
 */
const cjkStrongExtension = {
  name: "strong",
  level: "inline" as const,
  start(src: string) {
    const idx = src.indexOf("**");
    return idx >= 0 ? idx : undefined;
  },
  tokenizer(
    this: { lexer: { inlineTokens: (src: string) => Token[] } },
    src: string,
  ) {
    // 跳过 ***（交由嵌套或标准规则），且首尾不能紧贴空白
    const match = /^\*\*(?!\*)(?!\s)([^\n]+?)(?<!\s)\*\*(?!\*)/.exec(src);
    if (!match) return undefined;
    return {
      type: "strong",
      raw: match[0],
      text: match[1],
      tokens: this.lexer.inlineTokens(match[1]),
    };
  },
};

const cjkEmExtension = {
  name: "em",
  level: "inline" as const,
  start(src: string) {
    const match = /\*(?!\*)/.exec(src);
    return match ? match.index : undefined;
  },
  tokenizer(
    this: { lexer: { inlineTokens: (src: string) => Token[] } },
    src: string,
  ) {
    const match = /^\*(?!\*)(?!\s)([^\n*]+?)(?<!\s)\*(?!\*)/.exec(src);
    if (!match) return undefined;
    return {
      type: "em",
      raw: match[0],
      text: match[1],
      tokens: this.lexer.inlineTokens(match[1]),
    };
  },
};

/** 创建已注册中文加粗/斜体扩展的 `Marked` 实例。 */
export function createCjkMarked(options: { breaks: boolean }): Marked {
  const md = new Marked({ gfm: true, breaks: options.breaks });
  md.use({ extensions: [cjkStrongExtension, cjkEmExtension] });
  return md;
}

/** 按 `\n` 拆分文本并向目标数组推入 `text` / `br` 节点。 */
export function pushTextWithBreaks(
  target: {
    push: (
      ...items: Array<{ kind: "text"; text: string } | { kind: "br" }>
    ) => number;
  },
  text: string,
): void {
  const parts = text.split("\n");
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].length > 0) {
      target.push({ kind: "text", text: parts[i] });
    }
    if (i < parts.length - 1) {
      target.push({ kind: "br" });
    }
  }
}
