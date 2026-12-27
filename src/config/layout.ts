/**
 * 版面常量：断点、层级。
 *
 *   - 断点与 CSS `@media (min-width: 64rem)` / Tailwind `lg` 同源；
 *   - 浮层层级只在 `app.css` 的 `--z-*` 变量里定义一次，组件引用变量名。
 */

/** 宽版面断点（与 CSS `@media (min-width: 64rem)` / Tailwind `lg` 同源）。 */
export const DESKTOP_BREAKPOINT = "64rem";

/**
 * 窄版面媒体查询：严格小于宽版面断点，与 `min-width: 64rem` 数学互补、无缝衔接。
 *
 * 用法：`const compact = new MediaQuery(COMPACT_LAYOUT_QUERY)`。
 */
export const COMPACT_LAYOUT_QUERY = `(width < ${DESKTOP_BREAKPOINT})`;

/**
 * 浮层层级（对应 `app.css` 里的 `--z-*` 变量）。
 *
 * Tailwind 里用 `z-(--z-dialog)` 这种写法引用，改这里就等于全局改层级。
 * 数值之间的空隙是留给第三方浮层的（bits-ui 的 Select / Popover 默认 `z-50`，
 * 必须落在 Dialog 之下、内容之上）。
 */
export const Z_LAYER = {
  /** 答题反馈的背景氛围光晕：垫在题目内容之下 */
  flash: "--z-flash",
  /** 组件隔离上下文内的局部层叠（进度条 / 内描边 / 吸顶标题） */
  local: "--z-local",
  /** 视图内固定在顶部 / 底部的渐变遮罩与工具条 */
  contentChrome: "--z-content-chrome",
  /** shadcn Dialog（设置 / 总览） */
  dialog: "--z-dialog",
  /** 说明抽屉 / 移动端侧边栏抽屉：要盖住 Dialog，但低于 Toast */
  drawer: "--z-drawer",
  /** Tooltip、悬浮说明与挂在 body 的下拉/右键菜单（须高于移动端抽屉） */
  tooltip: "--z-tooltip",
  /**
   * 全局提示。**比 Tooltip 高一档**：提示落在 header 下沿，正好压在同步指示点
   * tooltip 展开的位置上，两者会重叠——同值时是 portal 后挂的 tooltip 赢。
   */
  toast: "--z-toast",
  /** 侧边栏拖拽 / 导入时的全屏遮罩 */
  blocker: "--z-blocker",
} as const;
