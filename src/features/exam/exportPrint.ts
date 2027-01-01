const PRINT_TITLE_FALLBACK = "考试答卷";
const PRINT_RESTORE_FALLBACK_MS = 60_000;

interface ActivePrintRestore {
  originalTitle: string;
  cancel: () => void;
}

let activeRestore: ActivePrintRestore | null = null;

/** 清理文件名中的非法字符并压缩连续空白与连字符。 */
export function sanitizePrintFilename(raw: string): string {
  return raw
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/-+/g, "-")
    .replace(/^[-.\s]+|[-.\s]+$/g, "");
}

function formatPrintTimestamp(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, "0");
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const hh = pad(date.getHours());
  const mm = pad(date.getMinutes());
  return `${y}${m}${d}-${hh}${mm}`;
}

/** 构造规范的 PDF 打印导出文件名（如 `题库名-考试答卷-20260419-1430`）。 */
export function formatExamPrintTitle(
  bankName: string,
  timestamp: number = Date.now(),
): string {
  const safeName = sanitizePrintFilename(bankName);
  const stamp = formatPrintTimestamp(timestamp);
  return safeName.length > 0
    ? `${safeName}-${PRINT_TITLE_FALLBACK}-${stamp}`
    : `${PRINT_TITLE_FALLBACK}-${stamp}`;
}

/**
 * 触发浏览器打印导出 PDF：
 * - 先将 `document.title` 设为清洗后的目标文件名（供浏览器「存储为 PDF」默认文件名使用）；
 * - 经微任务确认标题落位后调用 `window.print()`；
 * - 监听 `afterprint` 恢复原标题，并附带兜底定时器防止部分环境不触发 `afterprint`。
 */
export function exportExamToPrint(title: string): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const originalTitle = activeRestore?.originalTitle ?? document.title;
  activeRestore?.cancel();

  const sanitized = sanitizePrintFilename(title) || PRINT_TITLE_FALLBACK;
  document.title = sanitized;

  let restored = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

  const cleanup = () => {
    window.removeEventListener("afterprint", restoreTitle);
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (activeRestore?.cancel === cleanup) {
      activeRestore = null;
    }
  };

  const restoreTitle = () => {
    if (restored) return;
    restored = true;
    cleanup();
    if (document.title === sanitized) {
      document.title = originalTitle;
    }
  };

  activeRestore = { originalTitle, cancel: cleanup };
  window.addEventListener("afterprint", restoreTitle, { once: true });

  queueMicrotask(() => {
    if (restored) return;
    document.title = sanitized;
    try {
      window.print();
    } catch {
      restoreTitle();
      return;
    }
    if (!restored) {
      fallbackTimer = setTimeout(restoreTitle, PRINT_RESTORE_FALLBACK_MS);
    }
  });
}
