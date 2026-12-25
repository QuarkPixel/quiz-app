import { untrack } from "svelte";
import {
  BankImportSession,
  type BankFileMessage,
  type ImportResolveChoice,
} from "@/features/bankFiles";
import { BANK_PROMPT_META, loadBankPrompt } from "@/features/bankPrompts";
import { toastStore } from "@/features/toast.svelte";
import { appSound } from "@/sound";
import type { QuizSource } from "@/source/types";
import type { BankMode } from "@/types";
import {
  importIdle,
  importReading,
  importReport,
  isImportInFlight,
  overwriteRequestOf,
  promptState,
  reportMessageOf,
  startAnswering,
  stopAnswering,
  type ImportUiState,
} from "./sidebarState";

export const CREATE_NEW_CHOICE = "__create_new__";

function hasDraggedFiles(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  return types ? Array.from(types).includes("Files") : false;
}

/**
 * 侧边栏导入与拖拽投放控制器。
 * 统一管理文件选择、剪贴板导入、Prompt 复制、全窗口拖拽与覆盖询问状态机。
 */
export class SidebarImportController {
  importState = $state<ImportUiState>(importIdle());
  selectedOverwriteTarget = $state(CREATE_NEW_CHOICE);
  private dragDepth = $state(0);
  private fileInput: HTMLInputElement | null = null;

  readonly importInFlight = $derived(isImportInFlight(this.importState));
  readonly overwriteRequest = $derived(overwriteRequestOf(this.importState));
  readonly importMessage = $derived(reportMessageOf(this.importState));
  readonly isDraggingFile = $derived(this.dragDepth > 0 && !this.importInFlight);

  constructor(private readonly source: QuizSource) {}

  bindFileInput(el: HTMLInputElement | null): void {
    this.fileInput = el;
  }

  /** 在组件 `$effect` 中调用：每次弹出新的覆盖询问时重置默认选项。 */
  syncOverwriteDefault(): void {
    if (this.overwriteRequest) {
      untrack(() => {
        this.selectedOverwriteTarget = CREATE_NEW_CHOICE;
      });
    }
  }

  showReport(message: BankFileMessage): void {
    this.importState = importReport(message);
  }

  clearReport(): void {
    this.importState = importIdle();
  }

  openFileImport = (): void => {
    if (isImportInFlight(this.importState)) return;
    this.fileInput?.click();
  };

  onFileChosen = async (e: Event): Promise<void> => {
    const input = e.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = "";
    await this.importFiles(files);
  };

  async importFiles(files: File[]): Promise<void> {
    if (files.length === 0 || isImportInFlight(this.importState)) return;

    this.importState = importReading();
    try {
      const session = await BankImportSession.create(this.source, files);
      this.importState = promptState(session, session.currentPrompt());
    } finally {
      if (this.importState.kind === "reading") {
        this.importState = importIdle();
      }
    }
  }

  importFromClipboard = async (): Promise<void> => {
    if (isImportInFlight(this.importState)) return;

    this.importState = importReading();
    try {
      const session = await BankImportSession.createFromClipboard(this.source);
      this.importState = promptState(session, session.currentPrompt());
    } finally {
      if (this.importState.kind === "reading") {
        this.importState = importIdle();
      }
    }
  };

  copyPrompt = async (mode: BankMode): Promise<void> => {
    try {
      const [prompt, { writeText }] = await Promise.all([
        loadBankPrompt(mode),
        import("clipboard-polyfill"),
      ]);
      await writeText(prompt);
      toastStore.show(
        `已复制「${BANK_PROMPT_META[mode].label}」Prompt`,
        "粘贴到 AI 对话中，并附上原始内容",
        "success",
      );
      appSound.play("clipboard-copy");
    } catch {
      toastStore.show(
        "复制失败",
        "剪贴板不可用，请检查权限",
        "destructive",
      );
      appSound.play("action-failed");
    }
  };

  answerOverwrite = async (choice: ImportResolveChoice): Promise<void> => {
    const state = this.importState;
    if (state.kind !== "asking" || state.busy) return;

    this.importState = startAnswering(state);
    try {
      const prompt = await state.session.resolveOverwrite(choice);
      this.importState = promptState(state.session, prompt);
    } finally {
      this.importState = stopAnswering(this.importState);
    }
  };

  onWindowDragEnter = (event: DragEvent): void => {
    if (!hasDraggedFiles(event)) return;
    this.dragDepth += 1;
  };

  onWindowDragOver = (event: DragEvent): void => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "copy";
    }
  };

  onWindowDragLeave = (event: DragEvent): void => {
    if (event.relatedTarget === null) {
      this.dragDepth = 0;
      return;
    }
    if (!hasDraggedFiles(event)) return;
    this.dragDepth = Math.max(0, this.dragDepth - 1);
  };

  onWindowDrop = async (event: DragEvent): Promise<void> => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    this.dragDepth = 0;
    await this.importFiles(Array.from(event.dataTransfer?.files ?? []));
  };
}
