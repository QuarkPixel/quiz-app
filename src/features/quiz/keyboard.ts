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

const MODAL_DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]';

/**
 * 所有会接管键盘交互的浮层（模态对话框、警告框、下拉/右键菜单、列表弹层）。
 * 只要其中任意一个处于打开态，底层答题/记忆会话与应用级快捷键就必须让路。
 */
const MODAL_OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  "[data-bits-menu-content]",
].join(",");

function eventTargetElement(event: KeyboardEvent): Element | null {
  if (typeof Element === "undefined") return null;
  return event.target instanceof Element ? event.target : null;
}

function isOpenOverlayElement(el: Element): boolean {
  if (el.getAttribute("data-state") === "closed") return false;
  if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") {
    return false;
  }
  return true;
}

function getOpenModalOverlays(): Element[] {
  if (typeof document === "undefined") return [];
  return [...document.querySelectorAll(MODAL_OVERLAY_SELECTOR)].filter(
    isOpenOverlayElement,
  );
}

/** 是否处于输入法（IME）组词态（兼容 Safari / 旧版浏览器的 keyCode 229）。 */
export function isImeComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

/**
 * 是否是原生交互控件（按钮 / 链接 / 开关等）的激活键（Enter / Space）。
 * 这类按键落在交互元素上时必须让给原生点击，绝不能被全局快捷键劫持。
 */
export function isActivationKey(event: KeyboardEvent): boolean {
  return (
    event.key === "Enter" ||
    event.code === "Enter" ||
    event.code === "NumpadEnter" ||
    event.key === " " ||
    event.code === "Space"
  );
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
 * 当前是否存在打开的模态浮层（对话框 / 警告框 / 菜单 / 列表弹层），
 * 或本次键盘事件本身发生在浮层内部。
 *
 * 同时检查 `event.target`、`document.activeElement` 与已挂载 DOM：
 * `LazyDialog` 非 `compact` 形态会阻止打开时自动聚焦，此时焦点仍停在
 * `document.body`，只查 `event.target` 会把按键漏到底层会话。
 */
export function hasOpenModalOverlay(event?: KeyboardEvent): boolean {
  const target = event ? eventTargetElement(event) : null;
  const targetOverlay = target?.closest(MODAL_OVERLAY_SELECTOR) ?? null;
  if (targetOverlay && isOpenOverlayElement(targetOverlay)) return true;

  if (typeof document !== "undefined") {
    const active =
      document.activeElement instanceof Element ? document.activeElement : null;
    const activeOverlay = active?.closest(MODAL_OVERLAY_SELECTOR) ?? null;
    if (activeOverlay && isOpenOverlayElement(activeOverlay)) return true;
  }

  return getOpenModalOverlays().length > 0;
}

/**
 * 是否处于打开的对话框 / 浮层上下文（此时底层会话与普通快捷键一律让路）。
 * 刷题 / 记忆 / 全局设置 / 云同步 / 侧边栏共用同一口径。
 */
export function isInsideDialog(event: KeyboardEvent): boolean {
  return hasOpenModalOverlay(event);
}

/**
 * 焦点是否位于打开的模态对话框内部（不含菜单弹层，用于弹窗内单行输入 Enter 失焦）。
 */
export function isTargetInsideModalDialog(event: KeyboardEvent): boolean {
  const target = eventTargetElement(event);
  if (!target) return false;
  const dialog = target.closest(MODAL_DIALOG_SELECTOR);
  return dialog !== null && isOpenOverlayElement(dialog);
}

/**
 * 当前打开的浮层是否**仅**为可被面板快捷键直接切换 / 关闭的面板
 * （总览、当前题库设置、全局设置，均带 `data-dialog-shortcut`）。
 *
 * 嵌套在它们之上的抽屉（如云同步说明）、确认框或下拉/右键菜单均不带此标记，
 * 只要存在任意非可切换浮层，就不会被 `⌘O` / `⌘I` / `⌘⇧I` 穿透。
 */
export function isInsideSwitchableDialog(event: KeyboardEvent): boolean {
  const target = eventTargetElement(event);
  const targetOverlay = target?.closest(MODAL_OVERLAY_SELECTOR) ?? null;
  if (targetOverlay && isOpenOverlayElement(targetOverlay)) {
    if (!targetOverlay.hasAttribute("data-dialog-shortcut")) return false;
  }

  const openOverlays = getOpenModalOverlays();
  if (openOverlays.length > 0) {
    return openOverlays.every((el) => el.hasAttribute("data-dialog-shortcut"));
  }

  // 兼容单测中未挂载到 document.body 的离屏 dialog 节点
  return (
    targetOverlay !== null &&
    isOpenOverlayElement(targetOverlay) &&
    targetOverlay.hasAttribute("data-dialog-shortcut")
  );
}

export function hasSelectedText(): boolean {
  if (typeof window === "undefined" || !window.getSelection) return false;
  return (window.getSelection()?.toString().length ?? 0) > 0;
}
