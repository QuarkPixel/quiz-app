import type { BankMode } from "@/types";

/**
 * 题库导入与 Prompt 复制的单一触发桥接。
 *
 * `Sidebar.svelte` 持有唯一一份导入会话状态机、隐藏文件输入与结果弹窗；
 * 空状态（`App.svelte`）等外部入口通过此桥接调用同一条链路，不复制第二套状态。
 */
export interface BankImportHandlers {
  openFileImport: () => void;
  importFromClipboard: () => Promise<void>;
  copyPrompt: (mode: BankMode) => Promise<void>;
}

let currentHandlers: BankImportHandlers | null = null;

export const bankImportBridge = {
  register(handlers: BankImportHandlers): () => void {
    currentHandlers = handlers;
    return () => {
      if (currentHandlers === handlers) {
        currentHandlers = null;
      }
    };
  },

  openFileImport(): void {
    currentHandlers?.openFileImport();
  },

  importFromClipboard(): Promise<void> {
    return currentHandlers?.importFromClipboard() ?? Promise.resolve();
  },

  copyPrompt(mode: BankMode): Promise<void> {
    return currentHandlers?.copyPrompt(mode) ?? Promise.resolve();
  },
};
