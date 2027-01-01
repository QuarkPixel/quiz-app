import type { GeneralSnapshot } from "../types";
import type {
  ExamStoredState,
  MemoryProgress,
  MemoryStoredState,
  StoredState,
} from "@/types";

/**
 * **每个字段是否参与同步——同步层字段归属的唯一真相。**
 *
 * 新增字段必须在这里登记，否则编译期护栏（`POLICY_COVERAGE`）与
 * `tests/syncPolicy.test.ts` 会报错。题库进度不做逐字段合并，单边改动整份覆盖、
 * 双边改动进入 `conflict`；设备本地字段在收集时剥离、落盘时贴回本机值。
 */

/** 一份题库状态里**参与同步**的字段（路径形式，`memory.` / `exam.` 前缀表示嵌套段内字段）。 */
export const SYNCED_BANK_FIELDS = [
  "masteredIds",
  "masteredMistakes",
  "activePool",
  "currentRound",
  "settings",
  "resetRev",
  "memory.progress",
  "memory.settings",
  "memory.learnedDay",
  "memory.sessions",
  "exam.records",
  "exam.defaultConfig",
  "exam.autoNextOnSelection",
] as const;

/**
 * 覆写本地进度（云端拉取 / 备份恢复）时仍须保留的设备本地字段：
 * 纯视图偏好，与具体题库进度快照无关。
 */
export const PRESERVED_DEVICE_LOCAL_BANK_FIELDS = ["ui", "filterType"] as const;

/**
 * 不参与同步、但在云端 / 备份覆写本地进度时必须丢弃的临时会话字段：
 * - `quizSession` 强绑定覆写前的 `activePool` 与作答现场，继续贴回会把旧的
 *   判分页 / 错题重试页 / 作答草稿复活到新进度上；
 * - `exam.activeAttempt` 是本机实时作答现场（含 10 秒周期落盘的 `elapsedMs`、
 *   当前题光标 `currentId` 与超时弹窗态 `timeUpPrompted`），仅用于同设备刷新/暂停恢复，
 *   不跨设备上传，避免交卷后被陈旧远端快照把用户拉回答题模式。
 */
export const EPHEMERAL_DEVICE_LOCAL_BANK_FIELDS = [
  /**
   * 刷题模式的「屏上会话」（停在哪道题 / 判分页 / 作答草稿）。
   *
   * 它是**「我在哪」，不是进度**——和 `activeBank` 同一族。让它参与同步会出两个
   * 具体问题：
   *   1. `progressHash` 把光标也算进去 ⇒ 只换了一道题就判成「这个题库变了」，
   *      每一轮都白传一次分片、报一次「上传 1」；
   *   2. 远端只是光标更靠前，却会把整个题库判成 `download` 或 `conflict`，
   *      正在做题的人被弹一次"云端有更新"——而进度其实一模一样。
   *
   * 它仍然**落盘**（刷新后回到同一道题，见 `quiz/session/quizSession.ts`），
   * 只是不跨设备，且在外部覆写进度时随旧现场一并作废。
   */
  "quizSession",
  /**
   * 考试模式的「进行中答卷」（实时计时 `elapsedMs` / 当前题光标 / 未交卷草稿）。
   *
   * 计时器每 10 秒写盘一次，若纳入同步既会不断刷新本地脏态与后台上传，
   * 也会在切后台 / 多标签 / 陈旧远端读回场景下于交卷后把旧 `activeAttempt`
   * 写回本地、强行把用户拉回答题页。交卷归档后的 `exam.records` 才属于长期进度。
   */
  "exam.activeAttempt",
] as const;

/**
 * **明确不参与同步**的字段：每台设备各自维护的纯视图与本地会话状态。
 *
 * - `ui` / `filterType`：面板开合、题型筛选，覆写进度时保留；
 * - `quizSession` / `exam.activeAttempt`：屏上临时会话现场，仅本机刷新恢复，覆写进度时丢弃；
 * - （`general` 里的 `activeBank` 同理，见 `DEVICE_LOCAL_GENERAL_FIELDS`）。
 */
export const DEVICE_LOCAL_BANK_FIELDS = [
  ...PRESERVED_DEVICE_LOCAL_BANK_FIELDS,
  ...EPHEMERAL_DEVICE_LOCAL_BANK_FIELDS,
] as const;

/** `StoredState` 中按一层嵌套段登记字段的容器键名。 */
const NESTED_BANK_SECTIONS = ["memory", "exam"] as const;
type NestedBankSection = (typeof NESTED_BANK_SECTIONS)[number];

/**
 * 装载期检查：登记表里的路径**只能有一层**（`x`、`memory.x` 或 `exam.x`）。
 *
 * `stripDeviceLocal` 剥嵌套段时只按一层字段名匹配，登记成三层路径会过得了
 * 编译期护栏却永远匹配不上。只在开发/测试期抛（`import.meta.env.DEV`）。
 */
if (import.meta.env.DEV) {
  const nestedSections: readonly string[] = NESTED_BANK_SECTIONS;
  for (const path of [...SYNCED_BANK_FIELDS, ...DEVICE_LOCAL_BANK_FIELDS]) {
    const segments = path.split(".");
    const ok =
      segments.length === 1 ||
      (segments.length === 2 && nestedSections.includes(segments[0]));
    if (!ok) {
      throw new Error(
        `字段策略表里的路径只能有一层（\`x\` 或 \`${NESTED_BANK_SECTIONS.join(" / ")}.x\`），收到：${path}`,
      );
    }
  }
}

/** general 里参与同步的字段。`activeBank` 是设备本地的（各设备看自己的题库）。 */
export const SYNCED_GENERAL_FIELDS = [
  "library", // list：三方 + 顺序合并
  "defaultSettings", // scalar
  "globalSettings", // scalar
] as const;

export const DEVICE_LOCAL_GENERAL_FIELDS = [
  "activeBank", // 当前在看哪个题库是设备本地的事（URL 才是它的第二个真相）
] as const;

/**
 * 从 `GeneralSnapshot` 摘出可同步字段（白名单 `SYNCED_GENERAL_FIELDS`，剥掉 `activeBank`）。
 *
 * 用于哈希比对与变更检测，避免仅仅切换当前题库就触发同步或把本机标脏。
 */
export function stripDeviceLocalGeneral(
  general: GeneralSnapshot,
): Pick<GeneralSnapshot, (typeof SYNCED_GENERAL_FIELDS)[number]> {
  return {
    library: general.library,
    defaultSettings: general.defaultSettings,
    globalSettings: general.globalSettings,
  };
}

import { asRecord } from "./operators";
import { same } from "./same";

type Json = Record<string, unknown>;

/**
 * 从一份完整状态里**摘出可同步的部分**（收集 / 上传时用）。
 *
 * 只认登记过的字段：没登记的字段**不会**被同步出去，这是有意的——
 * 新加字段时忘了登记，表现是"这个字段不参与同步"（可见、可查），
 * 而不是"它以一种没人想清楚的方式参与同步"（隐形、难查）。
 */
export function stripDeviceLocal(state: unknown): Json | undefined {
  if (state === undefined) return undefined;
  if (state === null || typeof state !== "object" || Array.isArray(state))
    return undefined;
  const all = state as Json;
  // **白名单，不是黑名单**：只放行登记过的字段。
  //
  // 以前是「拷一份、删掉设备本地的那几个」，于是**没登记**的字段（新加的、或者
  // 属于设备本地的）会**原样被同步出去**，还会进 `bankProgressHash` / `bankFullHash`
  // ——与这段代码上面的注释（"没登记的字段不会被同步出去"）正好相反，而且是隐形的。
  const rest: Json = {};
  for (const path of SYNCED_BANK_FIELDS) {
    if (path.includes(".")) continue;
    if (path in all) rest[path] = all[path];
  }

  for (const section of NESTED_BANK_SECTIONS) {
    const nested = asRecord(all[section]);
    if (nested === undefined) continue;
    const prefix = `${section}.`;
    const kept: Json = {};
    for (const path of SYNCED_BANK_FIELDS) {
      if (!path.startsWith(prefix)) continue;
      const key = path.slice(prefix.length);
      if (key in nested) kept[key] = nested[key];
    }
    rest[section] = kept;
  }
  return rest;
}

/**
 * 把「可同步的部分」写回本地时，**仅保留与进度无关的本机视图偏好**（`ui` / `filterType`）。
 *
 * `quizSession` 与 `exam.activeAttempt` 属于绑定旧进度快照的临时屏上现场，覆写时必须丢弃，
 * 避免旧的判分页、重试草稿或未交卷考试复活到云端 / 备份的新进度上。
 */
export function attachDeviceLocal(
  syncable: unknown,
  existingLocal: unknown,
): Json | undefined {
  if (
    syncable === null ||
    typeof syncable !== "object" ||
    Array.isArray(syncable)
  ) {
    return undefined;
  }
  const local = asRecord(existingLocal);
  const next: Json = { ...(syncable as Json) };
  if (local !== undefined) {
    for (const field of PRESERVED_DEVICE_LOCAL_BANK_FIELDS) {
      if (field in local) next[field] = local[field];
    }
  }
  // `memory` / `exam` 段：**进来那份没有就保持没有**，不要凭空造一个 `{}`。
  // 以前无条件写 `next.memory = {...}` 会把「没有 memory 键」变成空壳 `memory: {}`，
  // 导致下游 `hasMemory` 之类判断翻面。
  return next;
}

/**
 * 两份快照的可同步进度是否一致（只比 `state` 并剥掉设备本地字段）。
 */
export function sameProgress(a: unknown, b: unknown): boolean {
  return same(
    stripDeviceLocal(asRecord(a)?.state) ?? null,
    stripDeviceLocal(asRecord(b)?.state) ?? null,
  );
}

// ── 编译期穷尽护栏 ──────────────────────────────────────────────────────────
//
// 下面这几行**故意放在 `src/` 里**（而不是测试文件）：`pnpm check` 只检查
// `src/**`，`tests/` 根本不参与类型检查——写在测试里等于没有护栏。
//
// 作用：给状态加字段却忘了在上面的表里登记，**类型检查直接不过**。
// 这比运行时断言强，不依赖测试有没有跑到那一条。
//
// ── 覆盖边界（**别以为它管得比这更多**）────────────────────────────────────
//
// 它盯的是这五处的**顶层**字段名：
//
//   `StoredState` / `MemoryStoredState` / `ExamStoredState` / `MemoryProgress` / `GeneralSnapshot`
//
// **管不到**的地方（审计逐条验证过，此处如实记着，免得下次又以为有护栏）：
//
//   - `settings` / `memory.settings` / `exam.defaultConfig` / `defaultSettings` /
//     `globalSettings` 里的新字段：这几个是**整块**同步的（走 `pickScalar`），所以
//     新字段会自动跟着走——"会不会同步"不需要护栏；但如果它是**设备本地**的（不该
//     跨设备），它就悄悄跟着走了，这一层没人拦。
//   - `library[*]`（`LibraryEntry`）里的新字段：同理，条目整体进比较与合并。
//   - `masteredMistakes[*]`：值一律取大，加键没问题。
//   - 落盘那一侧还有第二个白名单（`store.ts` 的 `persistedState`），
//     它有自己的护栏 `STORED_STATE_COVERAGE`——**那和这张表是两回事**：
//     登记成"可同步"却忘了进 `persistedState`，就是"登记了却永远存不进本地"。
//   - 路径**深度**由装载期检查兜（只能 `x`、`memory.x` 或 `exam.x`）。

type SyncedField = (typeof SYNCED_BANK_FIELDS)[number];
type DeviceLocalField = (typeof DEVICE_LOCAL_BANK_FIELDS)[number];

/** 仅提取指定嵌套段 `<section>.<field>` 的字段名。 */
type StripSectionPrefix<
  T,
  S extends NestedBankSection,
> = T extends `${S}.${infer Rest}` ? Rest : never;

/** 两个白名单都可能带嵌套段前缀，先合起来再按层拆。 */
type AnyField = SyncedField | DeviceLocalField;
/** 顶层字段：嵌套段容器键名单独放行。 */
type CoveredTopLevel =
  Exclude<AnyField, `${NestedBankSection}.${string}`> | NestedBankSection;
/** `memory` 段里的字段。 */
type CoveredMemory = StripSectionPrefix<AnyField, "memory">;
/** `exam` 段里的字段。 */
type CoveredExam = StripSectionPrefix<AnyField, "exam">;

/** 记忆卡片字段清单（供编译期穷尽护栏核对 `MemoryProgress` 字段覆盖）。 */
const CARD_FIELDS = [
  "state",
  "level",
  "streak",
  "nextDue",
  "fuzzy",
  "stability",
  "difficulty",
  "lastReview",
  "rev",
  "lapses",
] as const;

type UncoveredCard = Exclude<
  keyof MemoryProgress,
  (typeof CARD_FIELDS)[number]
>;
type UncoveredTopLevel = Exclude<keyof StoredState, CoveredTopLevel>;
type UncoveredMemory = Exclude<keyof MemoryStoredState, CoveredMemory>;
type UncoveredExam = Exclude<keyof ExamStoredState, CoveredExam>;
type UncoveredGeneral = Exclude<
  keyof GeneralSnapshot,
  | (typeof SYNCED_GENERAL_FIELDS)[number]
  | (typeof DEVICE_LOCAL_GENERAL_FIELDS)[number]
>;

/** 有漏登记的字段时，下面每个常量的类型都会变成 `never`，赋值 `true` 立刻编译不过。 */
type Covered<T> = [T] extends [never] ? true : never;

const CARD_FIELDS_COVERED: Covered<UncoveredCard> = true;
const TOP_LEVEL_FIELDS_COVERED: Covered<UncoveredTopLevel> = true;
const MEMORY_FIELDS_COVERED: Covered<UncoveredMemory> = true;
const EXAM_FIELDS_COVERED: Covered<UncoveredExam> = true;
const GENERAL_FIELDS_COVERED: Covered<UncoveredGeneral> = true;

/** 给测试用的锚点（顺带让上面几个常量不至于"声明未使用"）。 */
export const POLICY_COVERAGE = {
  card: CARD_FIELDS_COVERED,
  topLevel: TOP_LEVEL_FIELDS_COVERED,
  memory: MEMORY_FIELDS_COVERED,
  exam: EXAM_FIELDS_COVERED,
  general: GENERAL_FIELDS_COVERED,
} as const;
