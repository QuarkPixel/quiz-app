/**
 * ⌘⇧I（Mac）/ Ctrl+Shift+I（其他）：打开全局设置。
 *
 * 全局设置跟具体题库无关（宿主是 `Sidebar.svelte` 里的 `<GlobalSettings>`），
 * 所以这个快捷键也是**应用级**的：刷题 / 记忆 / 还没导入题库的空状态都能按，
 * 窗口监听就挂在 `Sidebar.svelte` 上（它始终挂载，且已经持有对话框开关）。
 *
 * 与 `SHORTCUTS.toggleSettings`（⌘I = 当前题库设置）只差一个 ⇧，
 * 两边不要写混。
 *
 * **两个模态视图必须先把它让出去**（刷题与记忆共用 `features/appShortcuts.ts`
 * 的 `createAppKeyboardHandler`，那里有一行早退）：题目级分发不认修饰键，
 * `i` 在第 9 个选项存在时正好是它的字母——不让的话 ⌘⇧I 会顺手选中 I 选项、
 * 甚至直接提交。
 */

import { SHORTCUTS } from "@/config";
import { isInsideDialog, isInsideSwitchableDialog } from "@/features/quiz";
import { globalSettingsDialog } from "@/features/globalSettingsDialog.svelte";

/** 键位本身是否匹配（不含输入框 / 对话框这类上下文判定）。 */
export function isGlobalSettingsShortcut(event: KeyboardEvent): boolean {
  const mod = event.metaKey || event.ctrlKey;
  return (
    mod &&
    event.shiftKey &&
    !event.altKey &&
    // ⇧ 会把 `key` 变成大写 "I"，所以先小写化再比
    event.key.toLowerCase() === SHORTCUTS.toggleGlobalSettings
  );
}

/**
 * 应用级处理：窗口收到 ⌘⇧I 就切换全局设置（已打开则关闭），返回这次按键是否被吃掉。
 *
 * 三种情况不介入：
 *   - 输入法组词中 / 已经被别人处理过
 *   - 焦点在**不可切换**的对话框里（确认框 / 嵌套抽屉等）；总览 / 题库设置 /
 *     全局设置自身带 `data-dialog-shortcut`，允许用 ⌘⇧I 直接关闭或切换过去
 *   - 按的不是这个键位
 */
export function handleGlobalSettingsShortcut(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing) return false;
  if (!isGlobalSettingsShortcut(event)) return false;
  if (isInsideDialog(event) && !isInsideSwitchableDialog(event)) return false;

  event.preventDefault();
  globalSettingsDialog.toggle();
  return true;
}
