/**
 * 本地全量备份与恢复：与云同步共享同一套快照数据模型与进度合并算子。
 *
 * 格式（`LocalBackupFile`）：
 *   {
 *     "kind": "quiz-app-backup",
 *     "version": 1,
 *     "exportedAt": 1700000000000,
 *     "general": GeneralSnapshot,
 *     "banks": Record<hash, BankSnapshot>
 *   }
 *
 * 恢复提供两种策略：
 *   - `merge`（推荐）：保留本地已有题库，新增备份里的题库，双方都有的题库走
 *     `mergeBankState` 无损合并进度；
 *   - `overwrite`：以备份为准整体覆盖本地题库与进度，保留设备本地字段。
 */

import {
  STORAGE_KEY_GENERAL,
  STORAGE_PREFIX_QUESTIONS,
  STORAGE_PREFIX_STATE,
} from "@/config";
import { isRecord } from "@/lib/utils";
import { notifyStorageWrite } from "@/lib/storageBus";
import { nextRev } from "@/lib/rev";
import { memoryModeDef } from "@/quiz/modes/memory";
import { quizModeDef } from "@/quiz/modes/quiz";
import { collectLocalState } from "./collect";
import { attachDeviceLocal } from "./model/policy";
import { mergeBankState } from "./model/merge";
import { mtimeOf } from "./storage";
import {
  normalizeGeneralSnapshot,
  type BankSnapshot,
  type GeneralSnapshot,
  type LibraryEntry,
} from "./types";

export const LOCAL_BACKUP_KIND = "quiz-app-backup";
export const LOCAL_BACKUP_VERSION = 2;
const MIN_SUPPORTED_LOCAL_BACKUP_VERSION = 1;

export interface LocalBackupData {
  kind: typeof LOCAL_BACKUP_KIND;
  version: typeof LOCAL_BACKUP_VERSION;
  exportedAt: number;
  general: GeneralSnapshot;
  banks: Record<string, BankSnapshot>;
}

export type ParseLocalBackupResult =
  | { ok: true; data: LocalBackupData; bankCount: number }
  | { ok: false; error: string };

export interface RestoreLocalBackupSummary {
  strategy: "merge" | "overwrite";
  totalBanks: number;
  addedBanks: number;
  mergedBanks: number;
  removedBanks: number;
}

function formatTimestamp(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    "-",
    pad(now.getHours()),
    pad(now.getMinutes()),
  ].join("");
}

/** 打包当前全部本地题库、进度与全局设置为一份完整备份 JSON。 */
export function createLocalBackup(now = new Date()): {
  filename: string;
  content: string;
  bankCount: number;
} {
  const local = collectLocalState(mtimeOf);
  const banks: Record<string, BankSnapshot> = {};
  for (const [bankId, record] of local.banks) {
    banks[bankId] = record.snapshot;
  }

  const payload: LocalBackupData = {
    kind: LOCAL_BACKUP_KIND,
    version: LOCAL_BACKUP_VERSION,
    exportedAt: now.getTime(),
    general: local.general,
    banks,
  };

  return {
    filename: `quiz-backup-${formatTimestamp(now)}.json`,
    content: JSON.stringify(payload),
    bankCount: local.banks.size,
  };
}



/** 校验并解析本地备份 JSON。 */
export function parseLocalBackup(raw: string): ParseLocalBackupResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "文件不是有效的 JSON 格式。" };
  }

  if (!isRecord(parsed) || parsed.kind !== LOCAL_BACKUP_KIND) {
    return {
      ok: false,
      error: "这不是本应用导出的完整备份文件。单份题库请从侧边栏导入。",
    };
  }

  if (
    typeof parsed.version !== "number" ||
    !Number.isInteger(parsed.version) ||
    parsed.version < MIN_SUPPORTED_LOCAL_BACKUP_VERSION ||
    parsed.version > LOCAL_BACKUP_VERSION
  ) {
    return {
      ok: false,
      error: `不支持的备份版本（v${String(parsed.version)}）。`,
    };
  }

  if (!isRecord(parsed.banks)) {
    return { ok: false, error: "备份文件缺少有效的题库数据。" };
  }

  const banks: Record<string, BankSnapshot> = {};
  for (const [bankId, entry] of Object.entries(parsed.banks)) {
    if (!isRecord(entry) || !Array.isArray(entry.questions)) {
      return { ok: false, error: `题库「${bankId}」的数据结构无效。` };
    }
    const mode =
      entry.mode === "memory"
        ? "memory"
        : entry.mode === "quiz" || entry.mode === undefined
          ? "quiz"
          : null;
    if (mode === null) {
      return { ok: false, error: `题库「${bankId}」的模式无效。` };
    }
    const validated =
      mode === "memory"
        ? memoryModeDef.validateQuestions(entry.questions)
        : quizModeDef.validateQuestions(entry.questions);
    if (!validated.ok) {
      const detail = validated.errors.slice(0, 2).join("；");
      return { ok: false, error: `题库「${bankId}」题目无效：${detail}` };
    }
    const name =
      typeof entry.name === "string" && entry.name.trim().length > 0
        ? entry.name
        : bankId;
    banks[bankId] = {
      mode,
      name,
      questions: validated.questions,
      ...(entry.state !== undefined ? { state: entry.state } : {}),
    };
  }

  const general = normalizeGeneralSnapshot(parsed.general);
  const exportedAt =
    typeof parsed.exportedAt === "number" && Number.isFinite(parsed.exportedAt)
      ? parsed.exportedAt
      : 0;

  return {
    ok: true,
    data: {
      kind: LOCAL_BACKUP_KIND,
      version: LOCAL_BACKUP_VERSION,
      exportedAt,
      general,
      banks,
    },
    bankCount: Object.keys(banks).length,
  };
}

function readLocalJson(key: string): unknown {
  const raw = localStorage.getItem(key);
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function writeAndNotify(key: string, value: string): void {
  localStorage.setItem(key, value);
  notifyStorageWrite(key);
}

function removeAndNotify(key: string): void {
  localStorage.removeItem(key);
  notifyStorageWrite(key);
}

function writeBankStatePreservingLocal(
  bankId: string,
  syncable: unknown,
  stampResetRev = false,
): void {
  const stateKey = STORAGE_PREFIX_STATE + bankId;
  const existing = readLocalJson(stateKey);
  let payload = syncable;
  if (stampResetRev && isRecord(syncable)) {
    const prevRev =
      isRecord(existing) && typeof existing.resetRev === "number"
        ? existing.resetRev
        : 0;
    const incomingRev =
      typeof syncable.resetRev === "number" ? syncable.resetRev : 0;
    payload = {
      ...syncable,
      resetRev: nextRev(Math.max(prevRev, incomingRev)),
    };
  }
  const next = attachDeviceLocal(payload, existing);
  if (next === undefined) {
    removeAndNotify(stateKey);
  } else {
    writeAndNotify(stateKey, JSON.stringify(next));
  }
}

function buildLibraryEntry(
  bankId: string,
  bank: BankSnapshot,
  fromGeneral: readonly LibraryEntry[],
): LibraryEntry {
  const existing = fromGeneral.find((entry) => entry.id === bankId);
  return {
    id: bankId,
    name: existing?.name || bank.name,
    mode: bank.mode,
    count: bank.questions.length,
    addedAt: existing?.addedAt ?? Date.now(),
  };
}

/**
 * 将本地备份恢复到 `localStorage`，并通过 `storageBus` 通知所有挂载视图刷新。
 *
 * 写入走 `localStorage.setItem`，若开启了云同步会自动被感知为本地改动并排队上传。
 */
export function restoreLocalBackup(
  backup: LocalBackupData,
  strategy: "merge" | "overwrite",
): RestoreLocalBackupSummary {
  const local = collectLocalState(mtimeOf);
  const currentGeneral = normalizeGeneralSnapshot(
    readLocalJson(STORAGE_KEY_GENERAL),
  );

  let addedBanks = 0;
  let mergedBanks = 0;
  let removedBanks = 0;

  if (strategy === "overwrite") {
    for (const bankId of local.banks.keys()) {
      if (!(bankId in backup.banks)) {
        removeAndNotify(STORAGE_PREFIX_QUESTIONS + bankId);
        removeAndNotify(STORAGE_PREFIX_STATE + bankId);
        removedBanks += 1;
      }
    }

    for (const [bankId, bank] of Object.entries(backup.banks)) {
      if (!local.banks.has(bankId)) addedBanks += 1;
      writeAndNotify(
        STORAGE_PREFIX_QUESTIONS + bankId,
        JSON.stringify(bank.questions),
      );
      writeBankStatePreservingLocal(bankId, bank.state, true);
    }

    const library: LibraryEntry[] = [];
    const seen = new Set<string>();
    for (const entry of backup.general.library) {
      const bank = backup.banks[entry.id];
      if (!bank || seen.has(entry.id)) continue;
      seen.add(entry.id);
      library.push(buildLibraryEntry(entry.id, bank, backup.general.library));
    }
    for (const [bankId, bank] of Object.entries(backup.banks)) {
      if (seen.has(bankId)) continue;
      seen.add(bankId);
      library.push(buildLibraryEntry(bankId, bank, backup.general.library));
    }

    const activeBank =
      currentGeneral.activeBank && currentGeneral.activeBank in backup.banks
        ? currentGeneral.activeBank
        : library[0]?.id ?? null;

    const nextGeneral: GeneralSnapshot = {
      activeBank,
      defaultSettings: backup.general.defaultSettings,
      globalSettings: backup.general.globalSettings,
      library,
    };
    writeAndNotify(STORAGE_KEY_GENERAL, JSON.stringify(nextGeneral));

    return {
      strategy,
      totalBanks: library.length,
      addedBanks,
      mergedBanks,
      removedBanks,
    };
  }

  // ── merge（智能合并） ────────────────────────────────────────────────────
  const nextLibrary: LibraryEntry[] = [...currentGeneral.library];
  const localIds = new Set(nextLibrary.map((entry) => entry.id));

  for (const [bankId, bank] of Object.entries(backup.banks)) {
    const localRecord = local.banks.get(bankId);
    if (!localRecord) {
      addedBanks += 1;
      writeAndNotify(
        STORAGE_PREFIX_QUESTIONS + bankId,
        JSON.stringify(bank.questions),
      );
      writeBankStatePreservingLocal(bankId, bank.state, true);
      if (!localIds.has(bankId)) {
        nextLibrary.push(
          buildLibraryEntry(bankId, bank, backup.general.library),
        );
        localIds.add(bankId);
      }
      continue;
    }

    mergedBanks += 1;
    const mergedState = mergeBankState({
      local: localRecord.snapshot.state,
      remote: bank.state,
      mode: bank.mode,
    });
    writeBankStatePreservingLocal(bankId, mergedState);
  }

  const activeBank =
    currentGeneral.activeBank &&
    nextLibrary.some((entry) => entry.id === currentGeneral.activeBank)
      ? currentGeneral.activeBank
      : nextLibrary[0]?.id ?? null;

  const hasLocalSettings =
    isRecord(currentGeneral.globalSettings) &&
    Object.keys(currentGeneral.globalSettings).length > 0;
  const hasLocalDefaults =
    isRecord(currentGeneral.defaultSettings) &&
    Object.keys(currentGeneral.defaultSettings).length > 0;

  const nextGeneral: GeneralSnapshot = {
    activeBank,
    defaultSettings: hasLocalDefaults
      ? currentGeneral.defaultSettings
      : backup.general.defaultSettings,
    globalSettings: hasLocalSettings
      ? currentGeneral.globalSettings
      : backup.general.globalSettings,
    library: nextLibrary,
  };
  writeAndNotify(STORAGE_KEY_GENERAL, JSON.stringify(nextGeneral));

  return {
    strategy,
    totalBanks: nextLibrary.length,
    addedBanks,
    mergedBanks,
    removedBanks,
  };
}

/** 清除本应用在 localStorage 中写入的所有键值（`quiz_app_*`），使本地回到首次访问状态。 */
export function clearAllLocalStorage(): void {
  const keysToRemove: string[] = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (key?.startsWith("quiz_app_")) {
      keysToRemove.push(key);
    }
  }
  for (const key of keysToRemove) {
    localStorage.removeItem(key);
  }
}
