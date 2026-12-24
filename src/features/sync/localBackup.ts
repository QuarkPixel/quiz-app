/**
 * 本地全量备份与恢复：与云同步共享同一套快照数据模型。
 *
 * 格式（`LocalBackupFile`）：
 *   {
 *     "kind": "quiz-app-backup",
 *     "version": 2,
 *     "exportedAt": 1700000000000,
 *     "general": GeneralSnapshot,
 *     "banks": Record<hash, BankSnapshot>
 *   }
 *
 * 恢复始终以备份为准整体覆盖本地题库与进度，并保留设备本地字段。
 * 此外，每次远程同步即将改写本地前会自动保留一份快照，供用户在全局设置中一键回退。
 */

import {
  STORAGE_KEY_GENERAL,
  STORAGE_KEY_SYNC_PRE_BACKUP,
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
  totalBanks: number;
  addedBanks: number;
  removedBanks: number;
}

export interface PreSyncBackupMeta {
  savedAt: number;
  bankCount: number;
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
 * 将本地备份以覆盖方式恢复到 `localStorage`，并通过 `storageBus` 通知所有挂载视图刷新。
 *
 * 写入走 `localStorage.setItem`，若开启了云同步会自动被感知为本地改动并排队上传。
 */
export function restoreLocalBackup(
  backup: LocalBackupData,
): RestoreLocalBackupSummary {
  const local = collectLocalState(mtimeOf);
  const currentGeneral = normalizeGeneralSnapshot(
    readLocalJson(STORAGE_KEY_GENERAL),
  );

  let addedBanks = 0;
  let removedBanks = 0;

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
    totalBanks: library.length,
    addedBanks,
    removedBanks,
  };
}

/**
 * 远程同步改写本地前自动保留一份本地快照（仅当本地至少有一份题库时写入）。
 * 写入失败（如配额不足）仅记录告警，不阻塞同步主流程。
 */
export function savePreSyncBackup(now = new Date()): boolean {
  try {
    const backup = createLocalBackup(now);
    if (backup.bankCount === 0) return false;
    localStorage.setItem(STORAGE_KEY_SYNC_PRE_BACKUP, backup.content);
    return true;
  } catch (error) {
    console.warn("[sync] 保留同步前备份失败（可能存储空间不足）", error);
    return false;
  }
}

/** 读取最近一次同步前自动保留的备份元信息；不存在或损坏时返回 `null`。 */
export function getPreSyncBackupMeta(): PreSyncBackupMeta | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SYNC_PRE_BACKUP);
    if (raw === null) return null;
    const parsed = parseLocalBackup(raw);
    if (!parsed.ok) return null;
    return {
      savedAt: parsed.data.exportedAt,
      bankCount: parsed.bankCount,
    };
  } catch {
    return null;
  }
}

/** 恢复最近一次同步前自动保留的本地快照（整份覆盖当前本地数据）。 */
export function restorePreSyncBackup(): RestoreLocalBackupSummary | null {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY_SYNC_PRE_BACKUP);
  } catch {
    return null;
  }
  if (raw === null) return null;
  const parsed = parseLocalBackup(raw);
  if (!parsed.ok) return null;
  return restoreLocalBackup(parsed.data);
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
