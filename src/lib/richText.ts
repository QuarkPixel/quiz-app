import { type Token, type Tokens } from "marked";
import {
  createCjkMarked,
  decodeEntities,
  pushTextWithBreaks,
} from "./markdownCore";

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
  | { kind: "list"; ordered: boolean; start: number; items: RichBlockNode[][] };

const md = createCjkMarked({ breaks: true });

function mapInlineTokens(
  tokens: readonly Token[] | undefined,
): RichInlineNode[] {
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

function mapTokensToBlocks(tokens: readonly Token[]): RichBlockNode[] {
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
        if (textToken.tokens && textToken.tokens.length > 0) {
          blocks.push({
            kind: "paragraph",
            children: mapInlineTokens(textToken.tokens),
          });
        } else {
          const children: RichInlineNode[] = [];
          pushTextWithBreaks(children, decodeEntities(textToken.text));
          blocks.push({ kind: "paragraph", children });
        }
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
          items: list.items.map((item) => mapTokensToBlocks(item.tokens)),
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

const MAX_CACHE_ENTRIES = 512;
const INLINE_MARKDOWN_HINT = /[\r\n\\*_~`<\[!&]/;
const BLOCK_MARKDOWN_HINT = /[\r\n\\*_~`<\[!&#>+\-|]/;
const BLOCK_START_HINT = /^(?:\s|\d+[.)])/;
const inlineCache = new Map<string, RichInlineNode[]>();
const blockCache = new Map<string, RichBlockNode[]>();

function cacheGet<T>(cache: Map<string, T>, key: string): T | undefined {
  const hit = cache.get(key);
  if (hit !== undefined) {
    // LRU 刷新：把命中的键移到末尾
    cache.delete(key);
    cache.set(key, hit);
  }
  return hit;
}

function cacheSet<T>(cache: Map<string, T>, key: string, value: T): T {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
  return value;
}

/** 将文本解析为行内富文本节点（适用于选项、填空答案、活动池等紧凑场景）。 */
export function parseRichInline(text: string): RichInlineNode[] {
  if (!text) return [];
  if (!INLINE_MARKDOWN_HINT.test(text)) {
    return [{ kind: "text", text }];
  }
  const cached = cacheGet(inlineCache, text);
  if (cached) return cached;

  const normalized = text.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const result: RichInlineNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].length > 0) {
      result.push(
        ...mapInlineTokens(md.Lexer.lexInline(lines[i], md.defaults)),
      );
    }
    if (i < lines.length - 1) {
      result.push({ kind: "br" });
    }
  }
  return cacheSet(inlineCache, text, result);
}

/** 将文本解析为块级富文本节点（适用于题干、记忆答案、总览预览等完整展示场景）。 */
export function parseRichBlocks(text: string): RichBlockNode[] {
  if (!text) return [];
  if (!BLOCK_MARKDOWN_HINT.test(text) && !BLOCK_START_HINT.test(text)) {
    const trimmed = text.trimEnd();
    return trimmed
      ? [{ kind: "paragraph", children: [{ kind: "text", text: trimmed }] }]
      : [];
  }
  const cached = cacheGet(blockCache, text);
  if (cached) return cached;

  const normalized = text.replace(/\r\n?/g, "\n");
  return cacheSet(blockCache, text, mapTokensToBlocks(md.lexer(normalized)));
}
