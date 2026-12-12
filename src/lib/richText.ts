import { Marked, type Token, type Tokens } from "marked";

/**
 * 有限 Markdown 子集的 AST 与解析器（基于 `marked.lexer()`，零 `{@html}`）。
 *
 * 支持语法：
 *   - 换行（单换行 → `<br>`，空行分段）
 *   - `**加粗**`、`*斜体*`、`~~删除线~~`、`` `行内代码` ``（完整支持中文及中文全角标点免空格）
 *   - 无序列表（`- ` / `* `）、有序列表（`1. `）
 *   - 围栏代码块（```` ``` ````）
 *
 * 不在白名单内的语法（标题 `#`、原始 HTML、表格、图片、链接等）一律退回纯文本展示，
 * 既免疫 XSS，也防止 AI 生成的排版元素撑破答题卡片版面。
 */

export type RichInlineNode =
  | { kind: "text"; text: string }
  | { kind: "br" }
  | { kind: "strong"; children: RichInlineNode[] }
  | { kind: "em"; children: RichInlineNode[] }
  | { kind: "del"; children: RichInlineNode[] }
  | { kind: "code"; text: string };

export type RichBlockNode =
  | { kind: "paragraph"; children: RichInlineNode[] }
  | { kind: "code"; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: RichInlineNode[][] };

const HTML_ENTITY_MAP: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&#x27;": "'",
};

/** 还原 `marked` 词法器转义的 HTML 实体（Svelte `{text}` 会自行安全转义）。 */
function decodeEntities(text: string): string {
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
  tokenizer(this: { lexer: { inlineTokens: (src: string) => Token[] } }, src: string) {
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
  tokenizer(this: { lexer: { inlineTokens: (src: string) => Token[] } }, src: string) {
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

const md = new Marked({ gfm: true, breaks: true });
md.use({ extensions: [cjkStrongExtension, cjkEmExtension] });

function pushTextWithBreaks(target: RichInlineNode[], text: string): void {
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

function mapInlineTokens(tokens: readonly Token[] | undefined): RichInlineNode[] {
  if (!tokens || tokens.length === 0) return [];
  const nodes: RichInlineNode[] = [];

  for (const token of tokens) {
    switch (token.type) {
      case "text": {
        const textToken = token as Tokens.Text;
        if (textToken.tokens && textToken.tokens.length > 0) {
          nodes.push(...mapInlineTokens(textToken.tokens));
        } else {
          pushTextWithBreaks(nodes, decodeEntities(textToken.text));
        }
        break;
      }
      case "escape":
        nodes.push({ kind: "text", text: (token as Tokens.Escape).text });
        break;
      case "br":
        nodes.push({ kind: "br" });
        break;
      case "strong":
        nodes.push({
          kind: "strong",
          children: mapInlineTokens((token as Tokens.Strong).tokens),
        });
        break;
      case "em":
        nodes.push({
          kind: "em",
          children: mapInlineTokens((token as Tokens.Em).tokens),
        });
        break;
      case "del":
        nodes.push({
          kind: "del",
          children: mapInlineTokens((token as Tokens.Del).tokens),
        });
        break;
      case "codespan":
        nodes.push({
          kind: "code",
          text: decodeEntities((token as Tokens.Codespan).text),
        });
        break;
      default:
        // 不在白名单内的行内语法（原始 HTML / 链接 / 图片等）统一作为纯文本展示
        pushTextWithBreaks(nodes, token.raw);
        break;
    }
  }

  return nodes;
}

function mapListItem(item: Tokens.ListItem): RichInlineNode[] {
  const result: RichInlineNode[] = [];
  for (const child of item.tokens) {
    if (child.type === "text") {
      const textToken = child as Tokens.Text;
      result.push(
        ...(textToken.tokens
          ? mapInlineTokens(textToken.tokens)
          : [{ kind: "text" as const, text: decodeEntities(textToken.text) }]),
      );
    } else if (child.type === "paragraph") {
      if (result.length > 0) result.push({ kind: "br" });
      result.push(...mapInlineTokens((child as Tokens.Paragraph).tokens));
    } else if (child.type !== "space") {
      if (result.length > 0) result.push({ kind: "br" });
      pushTextWithBreaks(result, child.raw.trimEnd());
    }
  }
  return result;
}

/** 将文本解析为行内富文本节点（适用于选项、填空答案、活动池等紧凑场景）。 */
export function parseRichInline(text: string): RichInlineNode[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const result: RichInlineNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].length > 0) {
      result.push(...mapInlineTokens(md.Lexer.lexInline(lines[i], md.defaults)));
    }
    if (i < lines.length - 1) {
      result.push({ kind: "br" });
    }
  }
  return result;
}

/** 将文本解析为块级富文本节点（适用于题干、记忆答案、总览预览等完整展示场景）。 */
export function parseRichBlocks(text: string): RichBlockNode[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n?/g, "\n");
  const tokens = md.lexer(normalized);
  const blocks: RichBlockNode[] = [];

  for (const token of tokens) {
    switch (token.type) {
      case "space":
        break;
      case "paragraph":
        blocks.push({
          kind: "paragraph",
          children: mapInlineTokens((token as Tokens.Paragraph).tokens),
        });
        break;
      case "text": {
        const textToken = token as Tokens.Text;
        blocks.push({
          kind: "paragraph",
          children: textToken.tokens
            ? mapInlineTokens(textToken.tokens)
            : [{ kind: "text", text: decodeEntities(textToken.text) }],
        });
        break;
      }
      case "code":
        blocks.push({
          kind: "code",
          text: (token as Tokens.Code).text,
        });
        break;
      case "list": {
        const list = token as Tokens.List;
        blocks.push({
          kind: "list",
          ordered: list.ordered,
          start: typeof list.start === "number" ? list.start : 1,
          items: list.items.map(mapListItem),
        });
        break;
      }
      default: {
        // 标题 / 引用 / 原始 HTML / 表格等不在白名单内，安全退回普通段落文本
        const raw = token.raw.trimEnd();
        if (raw.length > 0) {
          blocks.push({
            kind: "paragraph",
            children: parseRichInline(raw),
          });
        }
        break;
      }
    }
  }

  return blocks;
}
