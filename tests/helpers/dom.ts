/**
 * 共享 DOM / 键盘 / 弹窗测试辅助。
 */

import { flushSync, tick } from "svelte";

/**
 * 等待 bits-ui 对话框关闭：bits-ui 2.22+ 关窗先排一帧 rAF 再卸载。
 */
export async function flushDialogClose(): Promise<void> {
  flushSync();
  await tick();
  await new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => resolve());
    } else {
      queueMicrotask(resolve);
    }
  });
  flushSync();
  await tick();
}

/**
 * 读取 SwapFade 当前屏的纯文本（剔除正在退场的 `[data-swap-leaving]` 节点）。
 */
export function activeScreenText(root: ParentNode): string {
  const clone = (root as HTMLElement).cloneNode(true) as HTMLElement;
  for (const leaving of clone.querySelectorAll("[data-swap-leaving]")) {
    leaving.remove();
  }
  return clone.textContent ?? "";
}

/**
 * 在指定元素或 `window` 上派发可取消的 `keydown` 事件。
 */
export function keydownOn(
  target: EventTarget,
  key: string,
  init: KeyboardEventInit = {},
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  flushSync();
  return event;
}
