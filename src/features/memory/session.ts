/**
 * 记忆模式的两份「当日会话」——**纯函数，不碰 Svelte、不碰存储**。
 *
 * 会话记录回答的是 `memory.progress` 回答不了的问题：
 *
 *   - 学习：这一轮是哪一批、队列里还剩谁、现在停在哪一张、这张答过没有
 *   - 复习：今天这一轮还剩谁、真正过关了几张、每张还要连对几次 / 已经连对几次
 *
 * `progress` 仍然是**长期进度**的唯一真相（level / nextDue / lapses）；
 * 会话只是它上面的一层「今天 / 本轮」的脚手架，结束就删。两份记录都按需创建，
 * 没有进行中的会话时 `memory.sessions` 整个字段不存在。
 *
 * ── 两条硬规矩 ──────────────────────────────────────────────────────────────
 *
 * 1. **队列是卡片的顺序，不是集合**：`queue[0]` 永远是下一张；`currentId`
 *    要么在队列里，要么是 `null`。
 * 2. **`doneIds` 是墓碑**：一张卡一旦过关，任何旧 `targets` 都不能把它复活。
 */

import type {
  DayKey,
  MemoryLearningSession,
  MemoryReviewPenalty,
  MemoryReviewSession,
  MemorySessionsState,
  MemoryRoundState,
} from "@/types";
import { isRecord } from "@/lib/utils";
import { normalizeDayKey } from "./day";
import { normalizeMemoryProgress } from "./normalize";
import { memoryRoundRemaining, normalizeMemoryRound } from "./round";

function toNonNegativeInt(value: unknown, fallback = 0): number {
  const numberValue = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numberValue)) return fallback;
  return Math.max(0, Math.floor(numberValue));
}

export function uniqueIds(
  value: unknown,
  validIds?: ReadonlySet<string>,
): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0) continue;
    if (seen.has(item)) continue;
    if (validIds !== undefined && !validIds.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result;
}

function filteredRecord(
  value: unknown,
  min: number,
  keep: (id: string) => boolean,
): Record<string, number> {
  const result: Record<string, number> = {};
  if (!isRecord(value)) return result;
  for (const [id, raw] of Object.entries(value)) {
    if (!keep(id)) continue;
    const numberValue = toNonNegativeInt(raw, min);
    if (numberValue < min) continue;
    result[id] = numberValue;
  }
  return result;
}

/** 会话 id：只用于「两台设备是不是同一轮」，不需要密码学强度。 */
export function createSessionId(): string {
  const cryptoObject = globalThis.crypto;
  if (cryptoObject && typeof cryptoObject.randomUUID === "function") {
    return cryptoObject.randomUUID();
  }
  return `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// ── 学习会话 ────────────────────────────────────────────────────────────────

export function createLearningSession(params: {
  round: MemoryRoundState;
  queue: readonly string[];
  day: DayKey;
  currentId?: string | null;
  answered?: boolean;
  id?: string;
  rev?: number;
}): MemoryLearningSession {
  const round = normalizeMemoryRound(params.round) ?? params.round;
  const remainingList = memoryRoundRemaining(round);
  const remaining = new Set(remainingList);
  const queue = uniqueIds(params.queue).filter((id) => remaining.has(id));
  const queueSet = new Set(queue);
  for (const id of remainingList) {
    if (!queueSet.has(id)) {
      queueSet.add(id);
      queue.push(id);
    }
  }
  const currentId =
    params.currentId && queueSet.has(params.currentId)
      ? params.currentId
      : null;
  return {
    id: params.id?.trim() || createSessionId(),
    day: normalizeDayKey(params.day) ?? 0,
    round,
    queue,
    currentId,
    answered: currentId !== null && params.answered === true,
    rev: toNonNegativeInt(params.rev),
  };
}

export function normalizeLearningSession(
  raw: unknown,
  validIds?: ReadonlySet<string>,
): MemoryLearningSession | undefined {
  if (!isRecord(raw)) return undefined;

  const round = normalizeMemoryRound(raw.round, validIds);
  if (!round) return undefined;

  const remainingList = memoryRoundRemaining(round);
  const remaining = new Set(remainingList);
  const queue = uniqueIds(raw.queue, validIds).filter((id) =>
    remaining.has(id),
  );
  const queueSet = new Set(queue);
  for (const id of remainingList) {
    if (!queueSet.has(id)) {
      queueSet.add(id);
      queue.push(id);
    }
  }

  const currentId =
    typeof raw.currentId === "string" && queue.includes(raw.currentId)
      ? raw.currentId
      : null;
  // 没有 id 的老数据（只可能是手工改过的）用这一批卡拼一个稳定身份：
  // 两台设备读到同一批卡时必须算出同一个 id，才不会被当成两轮。
  const rawId = typeof raw.id === "string" ? raw.id.trim() : "";
  const id = rawId.length > 0 ? rawId : `legacy:${round.cardIds.join(",")}`;

  return {
    id,
    day: normalizeDayKey(raw.day) ?? 0,
    round,
    queue,
    currentId,
    answered: currentId !== null && raw.answered === true,
    rev: toNonNegativeInt(raw.rev),
  };
}

// ── 复习会话 ────────────────────────────────────────────────────────────────

function filteredPenalties(
  value: unknown,
  keep: (id: string) => boolean,
): Record<string, MemoryReviewPenalty> | undefined {
  if (!isRecord(value)) return undefined;
  const result: Record<string, MemoryReviewPenalty> = {};
  let hasAny = false;
  for (const [id, raw] of Object.entries(value)) {
    if (!keep(id) || !isRecord(raw)) continue;
    if (raw.kind !== "fuzzy" && raw.kind !== "forget") continue;
    const base = normalizeMemoryProgress(raw.base);
    if (!base) continue;
    result[id] = { kind: raw.kind, base };
    hasAny = true;
  }
  return hasAny ? result : undefined;
}

export function createReviewSession(params: {
  day: DayKey;
  queue: readonly string[];
  currentId?: string | null;
  answered?: boolean;
  doneIds?: readonly string[];
  touchedIds?: readonly string[];
  targets?: Record<string, number>;
  failed?: readonly string[];
  streaks?: Record<string, number>;
  penalties?: Record<string, MemoryReviewPenalty>;
  rev?: number;
}): MemoryReviewSession {
  const doneIds = uniqueIds(params.doneIds ?? []);
  const done = new Set(doneIds);
  const queue = uniqueIds(params.queue).filter((id) => !done.has(id));
  const currentId =
    params.currentId && queue.includes(params.currentId)
      ? params.currentId
      : null;
  const penalties = filteredPenalties(params.penalties, (id) => !done.has(id));
  return {
    day: normalizeDayKey(params.day) ?? 0,
    queue,
    currentId,
    answered: currentId !== null && params.answered === true,
    doneIds,
    touchedIds: uniqueIds(params.touchedIds ?? []),
    targets: filteredRecord(params.targets, 1, (id) => !done.has(id)),
    failed: uniqueIds(params.failed ?? []).filter((id) => !done.has(id)),
    streaks: filteredRecord(params.streaks, 0, (id) => !done.has(id)),
    ...(penalties ? { penalties } : {}),
    rev: toNonNegativeInt(params.rev),
  };
}

export function normalizeReviewSession(
  raw: unknown,
  validIds?: ReadonlySet<string>,
): MemoryReviewSession | undefined {
  if (!isRecord(raw)) return undefined;
  const day = normalizeDayKey(raw.day);
  if (day === undefined) return undefined;

  const doneIds = uniqueIds(raw.doneIds, validIds);
  const done = new Set(doneIds);
  const queue = uniqueIds(raw.queue, validIds).filter((id) => !done.has(id));
  const currentId =
    typeof raw.currentId === "string" && queue.includes(raw.currentId)
      ? raw.currentId
      : null;

  const penalties = filteredPenalties(
    raw.penalties,
    (id) => (validIds === undefined || validIds.has(id)) && !done.has(id),
  );

  return {
    day,
    queue,
    currentId,
    answered: currentId !== null && raw.answered === true,
    doneIds,
    touchedIds: uniqueIds(raw.touchedIds, validIds),
    targets: filteredRecord(raw.targets, 1, (id) => !done.has(id)),
    failed: uniqueIds(raw.failed, validIds).filter((id) => !done.has(id)),
    streaks: filteredRecord(raw.streaks, 0, (id) => !done.has(id)),
    ...(penalties ? { penalties } : {}),
    rev: toNonNegativeInt(raw.rev),
  };
}

/** 丢掉题库里已不存在的卡（题被删 / id 改了）。 */
export function pruneReviewSession(
  session: MemoryReviewSession,
  validIds: ReadonlySet<string>,
): MemoryReviewSession | undefined {
  const doneIds = session.doneIds.filter((id) => validIds.has(id));
  const done = new Set(doneIds);
  const queue = session.queue.filter((id) => validIds.has(id) && !done.has(id));
  const inQueue = new Set(queue);
  const currentId =
    session.currentId && inQueue.has(session.currentId)
      ? session.currentId
      : null;
  const penalties = filteredPenalties(
    session.penalties,
    (id) => validIds.has(id) && !done.has(id),
  );
  return {
    ...session,
    queue,
    currentId,
    answered: currentId !== null && session.answered,
    doneIds,
    touchedIds: session.touchedIds.filter((id) => validIds.has(id)),
    targets: filteredRecord(session.targets, 1, (id) => inQueue.has(id)),
    failed: session.failed.filter((id) => validIds.has(id) && !done.has(id)),
    streaks: filteredRecord(session.streaks, 0, (id) => inQueue.has(id)),
    ...(penalties ? { penalties } : {}),
  };
}

/** 按谓词统一裁掉已失效卡片（供运行时 `MemoryReviewRun` 与落盘 `MemoryReviewSession` 复用）。 */
export function filterReviewFields<
  T extends {
    targets: Record<string, number>;
    failed: readonly string[];
    streaks: Record<string, number>;
    penalties?: Record<string, MemoryReviewPenalty>;
  },
>(
  source: T,
  keep: (id: string) => boolean,
): {
  targets: Record<string, number>;
  failed: string[];
  streaks: Record<string, number>;
  penalties?: Record<string, MemoryReviewPenalty>;
} {
  const penalties = filteredPenalties(source.penalties, keep);
  return {
    targets: filteredRecord(source.targets, 1, keep),
    failed: source.failed.filter(keep),
    streaks: filteredRecord(source.streaks, 0, keep),
    ...(penalties ? { penalties } : {}),
  };
}

/** 从复习会话里移除单张卡（如手动标为已掌握），统一清理队列/计数/降级记录并递增 `rev`。 */
export function removeCardFromReviewSession(
  session: MemoryReviewSession,
  id: string,
  nextRevValue: number,
): MemoryReviewSession {
  const { penalties: _prevPenalties, ...rest } = session;
  const without = (ids: readonly string[]) =>
    ids.filter((other) => other !== id);
  const filtered = filterReviewFields(session, (other) => other !== id);
  return {
    ...rest,
    queue: without(session.queue),
    doneIds: without(session.doneIds),
    touchedIds: without(session.touchedIds),
    targets: filtered.targets,
    failed: filtered.failed,
    streaks: filtered.streaks,
    ...(filtered.penalties ? { penalties: filtered.penalties } : {}),
    currentId: session.currentId === id ? null : session.currentId,
    rev: nextRevValue,
  };
}

/** 丢掉题库里已不存在的卡（学习轮那一侧）。 */
export function pruneLearningSession(
  session: MemoryLearningSession | undefined,
  validIds: ReadonlySet<string>,
): MemoryLearningSession | undefined {
  if (!session) return undefined;
  const normalized = normalizeLearningSession(session, validIds);
  if (!normalized) return undefined;
  return normalized;
}

// ── 两份记录一起 ────────────────────────────────────────────────────────────

export function normalizeSessions(
  raw: unknown,
  validIds?: ReadonlySet<string>,
): MemorySessionsState | undefined {
  if (!isRecord(raw)) return undefined;
  const learning = normalizeLearningSession(raw.learning, validIds);
  const review = normalizeReviewSession(raw.review, validIds);
  if (!learning && !review) return undefined;
  return {
    ...(learning ? { learning } : {}),
    ...(review ? { review } : {}),
  };
}
