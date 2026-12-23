/**
 * 全局正文与装饰宽体字体加载器（单一真相来源）。
 *
 * - 非衬线（默认）：复合字体 `QuizSans`（Inter 精调西文/数字）+ `Noto Sans SC`
 * - 衬线：复合字体 `QuizSerif`（EB Garamond 精调西文/数字）+ `Noto Serif SC`
 * - 装饰宽体（固定）：`Syne`（用于 `NEW` / `PREVIEW`、进度条、选项徽标、窗口底栏 `ID / HASH`）
 *
 * 西文复合 `@font-face` 定义在 `src/composite-fonts.css`（浏览器仅下载当前命中家族的分片）；
 * 这里按需向 `<head>` 注入对应汉字基础字体与 `Syne` 的 Google Fonts 样式表。
 */

export type FontFamily = "sans" | "serif";

const GOOGLE_FONTS_BASE = "https://fonts.googleapis.com/css2";

const FONT_STYLESHEETS: Record<FontFamily, readonly string[]> = {
  sans: [
    `${GOOGLE_FONTS_BASE}?family=Noto+Sans+SC:wght@400;500;600;700&display=swap`,
  ],
  serif: [
    // 不请求 400：按 CSS Fonts 4 匹配规则，400 会向上命中 500，
    // 仅加粗衬线正文，不改动共用的 Syne 装饰字体字重。
    `${GOOGLE_FONTS_BASE}?family=Noto+Serif+SC:wght@500;600;700&display=swap`,
  ],
};

const DISPLAY_FONT_STYLESHEET = `${GOOGLE_FONTS_BASE}?family=Syne:wght@500;600;700&display=swap`;

const injectedStylesheets = new Set<string>();

function ensureStylesheets(urls: readonly string[]): void {
  if (
    import.meta.env?.MODE === "test" ||
    typeof document === "undefined" ||
    !document.head
  ) {
    return;
  }
  for (const url of urls) {
    if (injectedStylesheets.has(url)) continue;
    injectedStylesheets.add(url);
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = url;
    link.dataset.quizFont = "true";
    document.head.appendChild(link);
  }
}

/** 按需注入当前汉字基础字体与装饰宽体 `Syne` 所需的外部样式表（幂等去重）。 */
export function ensureAppFonts(fontFamily: FontFamily): void {
  ensureStylesheets([DISPLAY_FONT_STYLESHEET, ...FONT_STYLESHEETS[fontFamily]]);
}
