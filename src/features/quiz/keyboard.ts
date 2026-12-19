const INTERACTIVE_TARGET_SELECTOR = [
  "button",
  "a[href]",
  "area[href]",
  "summary",
  "iframe",
  "object",
  "embed",
  "audio[controls]",
  "video[controls]",
  "[tabindex]:not([tabindex='-1'])",
  "[role='button']",
  "[role='checkbox']",
  "[role='combobox']",
  "[role='gridcell']",
  "[role='link']",
  "[role='listbox']",
  "[role='menuitem']",
  "[role='menuitemcheckbox']",
  "[role='menuitemradio']",
  "[role='option']",
  "[role='radio']",
  "[role='searchbox']",
  "[role='slider']",
  "[role='spinbutton']",
  "[role='switch']",
  "[role='tab']",
  "[role='textbox']",
  "[role='treeitem']",
].join(",");

function eventTargetElement(event: KeyboardEvent): Element | null {
  if (typeof Element === "undefined") return null;
  return event.target instanceof Element ? event.target : null;
}

export function isEditingTarget(event: KeyboardEvent): boolean {
  const target = eventTargetElement(event);
  if (!target) return false;

  return (
    target.closest("input, textarea, select, [contenteditable]") !== null ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

/**
 * 焦点是否位于多行编辑区（textarea / contenteditable），此时 Enter 应保留原生换行。
 */
export function isMultilineEditingTarget(event: KeyboardEvent): boolean {
  const target = eventTargetElement(event);
  if (!target) return false;

  return (
    target.closest("textarea, [contenteditable]") !== null ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

export function isInteractiveTarget(event: KeyboardEvent): boolean {
  const target = eventTargetElement(event);
  if (!target) return false;

  return (
    isEditingTarget(event) ||
    target.closest(INTERACTIVE_TARGET_SELECTOR) !== null
  );
}

/**
 * 焦点是否在打开的对话框里（此时只允许对话框自己的 Esc / Enter 生效）。
 * 刷题 / 记忆两个模式的处理器共用同一口径。
 */
export function isInsideDialog(event: KeyboardEvent): boolean {
  const target = eventTargetElement(event);
  if (!target) return false;

  return target.closest('[role="dialog"]') !== null;
}

/**
 * 焦点所在的最近一层对话框是否是可被快捷键直接切换 / 关闭的面板
 * （总览、当前题库设置、全局设置）。
 *
 * 嵌套在它们之上的抽屉（如云同步说明）或无快捷键的确认框不带 `data-dialog-shortcut`，
 * 因此不会被 `⌘O` / `⌘I` / `⌘⇧I` 穿透。
 */
export function isInsideSwitchableDialog(event: KeyboardEvent): boolean {
  const target = eventTargetElement(event);
  if (!target) return false;

  const dialog = target.closest('[role="dialog"]');
  return dialog?.hasAttribute("data-dialog-shortcut") === true;
}

export function hasSelectedText(): boolean {
  if (typeof window === "undefined" || !window.getSelection) return false;
  return (window.getSelection()?.toString().length ?? 0) > 0;
}
