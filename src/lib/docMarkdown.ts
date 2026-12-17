import { Marked, type Token, type Tokens } from "marked";

/**
 * 面向说明文档（如「关于」窗口）的 Markdown AST 解析器（基于 `marked.lexer()`，零 `{@html}`）。
 *
 * 与 `src/lib/richText.ts`（面向题干/选项的极简白名单）区分：
 *   - 额外支持标题（`h2` / `h3`）、表格、引用块、分割线与安全外链（仅放行 `http:` / `https:`）；
 *   - 忽略原始 HTML 与注释（如文档顶部给维护者看的同步说明注释），杜绝 XSS。
 */

export type DocInlineNode =
  | { kind: "text"; text: string }
  | { kind: "br" }
  | { kind: "strong"; children: DocInlineNode[] }
  | { kind: "em"; children: DocInlineNode[] }
  | { kind: "del"; children: DocInlineNode[] }
  | { kind: "code"; text: string }
  | { kind: "link"; href: string; children: DocInlineNode[] };

export type DocBlockNode =
  | { kind: "heading"; depth: 2 | 3; children: DocInlineNode[] }
  | { kind: "paragraph"; children: DocInlineNode[] }
  | { kind: "code"; lang: string; text: string }
  | { kind: "blockquote"; blocks: DocBlockNode[] }
  | { kind: "list"; ordered: boolean; start: number; items: DocBlockNode[][] }
  | {
      kind: "table";
      headers: DocInlineNode[][];
      rows: DocInlineNode[][][];
    }
  | { kind: "hr" };

const HTML_ENTITY_MAP: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&#x27;": "'",
};

function decodeEntities(text: string): string {
  return text.replace(
    /&(?:amp|lt|gt|quot|#39|#x27);/g,
    (entity) => HTML_ENTITY_MAP[entity] ?? entity,
  );
}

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

const md = new Marked({ gfm: true, breaks: false });
md.use({ extensions: [cjkStrongExtension, cjkEmExtension] });

function isSafeHttpUrl(href: string): boolean {
  try {
    const parsed = new URL(href);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function pushTextWithBreaks(target: DocInlineNode[], text: string): void {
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

function mapInlineTokens(tokens: readonly Token[] | undefined): DocInlineNode[] {
  if (!tokens || tokens.length === 0) return [];
  const nodes: DocInlineNode[] = [];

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
      case "link": {
        const link = token as Tokens.Link;
        const children = mapInlineTokens(link.tokens);
        if (isSafeHttpUrl(link.href)) {
          nodes.push({ kind: "link", href: link.href, children });
        } else {
          nodes.push(...children);
        }
        break;
      }
      case "html":
        // 忽略内联原始 HTML / 注释
        break;
      default:
        pushTextWithBreaks(nodes, token.raw);
        break;
    }
  }

  return nodes;
}

function mapTokensToBlocks(tokens: readonly Token[]): DocBlockNode[] {
  const blocks: DocBlockNode[] = [];

  for (const token of tokens) {
    switch (token.type) {
      case "space":
      case "html":
        // 忽略空白与原始 HTML（含文档顶部给维护者的同步注释）
        break;
      case "heading": {
        const heading = token as Tokens.Heading;
        const depth: 2 | 3 = heading.depth <= 2 ? 2 : 3;
        blocks.push({
          kind: "heading",
          depth,
          children: mapInlineTokens(heading.tokens),
        });
        break;
      }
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
          const children: DocInlineNode[] = [];
          pushTextWithBreaks(children, decodeEntities(textToken.text));
          blocks.push({ kind: "paragraph", children });
        }
        break;
      }
      case "code": {
        const code = token as Tokens.Code;
        blocks.push({
          kind: "code",
          lang: code.lang ?? "",
          text: code.text,
        });
        break;
      }
      case "blockquote": {
        const quote = token as Tokens.Blockquote;
        blocks.push({
          kind: "blockquote",
          blocks: mapTokensToBlocks(quote.tokens),
        });
        break;
      }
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
      case "table": {
        const table = token as Tokens.Table;
        blocks.push({
          kind: "table",
          headers: table.header.map((cell) => mapInlineTokens(cell.tokens)),
          rows: table.rows.map((row) =>
            row.map((cell) => mapInlineTokens(cell.tokens)),
          ),
        });
        break;
      }
      case "hr":
        blocks.push({ kind: "hr" });
        break;
      default: {
        const raw = token.raw.trimEnd();
        if (raw.length > 0) {
          blocks.push({
            kind: "paragraph",
            children: [{ kind: "text", text: raw }],
          });
        }
        break;
      }
    }
  }

  return blocks;
}

/** 将说明文档 Markdown 解析为结构化块级节点。 */
export function parseDocMarkdown(markdown: string): DocBlockNode[] {
  if (!markdown) return [];
  const normalized = markdown.replace(/\r\n?/g, "\n");
  return mapTokensToBlocks(md.lexer(normalized));
}
