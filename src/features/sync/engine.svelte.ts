/**
 * 同步引擎：把「本地改了什么 / 云端改了什么」跑成实际的 Gitee 读写。
 *
 * 触发时机：
 *   - **打开 / 刷新页面**（配好之后）立刻对一次账
 *   - 本地任何 `quiz_app_*` 写入 → 防抖 20 秒后同步（连续写入会一直推后）
 *   - 页面重新可见 / 窗口获得焦点（30 秒节流）→ 静默检查云端有没有新东西
 *   - 定时轮询（3 分钟，只在页面可见时）
 *   - 设置面板里的「立即同步 / 上传 / 下载」
 *
 * **不需要任何服务器**：直接请求 gitee.com 的 API，令牌走 `Authorization` 头。
 *
 * ── 同步单元是「题库」──────────────────────────────────────────────────────
 *
 * 分片文件（`_general.json` + `banks-0..8.json`）只是绕开 Gitee「一条 Gist 最多
 * 10 个文件」的容器。覆盖、冲突、删除全部按题库逐条判定（见 `decision.ts`），
 * 所以同一片里的题库互不牵连。
 *
 * ── 几条不能违反的规矩 ─────────────────────────────────────────────────────
 *
 * 1. **推上去的内容必须是「应用完拉取之后」重新收集的**，不能拿同步开始时
 *    收集的旧快照去推——线上真出过：新设备把「空壳 general」推上云端，
 *    于是所有设备的题库列表都被清空了。
 * 2. **本地默认是只读的**：只有"云端确实包含本地没有的内容"时才写本地
 *    （`BankSyncKind` 里的 `download` / `remove-local`）。
 *    `upload` 那一支不许碰进度——这正是"我在同一台设备上做题，云端不该反过来
 *    覆盖我"的落点。判定只看内容，不看 mtime（见 `decision.ts`）。
 * 3. **冲突绝不自动选一边**：题目分叉且两边都改过时进入 conflict，弹窗 + 设置
 *    面板让用户选，决定前那个题库（连同它所在的分片）都不动。
 * 4. **云端要写本地、但用户正在做这个题库 → 先问一句**（`SyncPromptState` 的
 *    `remote-write`）。没在做就静默落地，不弹。
 * 5. **落盘之后不整页刷新**：写入走 `applyRemoteValue`，它广播键名
 *    （`@/lib/storageBus`），持有内存副本的（两个 Session / BankStore /
 *    GlobalSettingsStore）各自重读。以前那一版在这里 `location.reload()`，
 *    正在答题的人会看到页面自己跳一下，作答草稿与滚动位置一起丢——那是用
 *    暴力掩盖「内存与盘上没有通道」这件事，不是设计。
 *
 * ── 状态怎么表示 ───────────────────────────────────────────────────────────
 *
 * 以前「同步现在处于什么状况」是 `status.phase` 加上**四个独立布尔**拼的：
 *
 *   `pendingChanges` / `targetMissing` / `storageBlocked` / `localChangeFallback`
 *
 * 四个布尔能拼出 16 种组合，而真实存在的只有几种：探针只会给出一种存储结论，
 * 所以「存储写不进去」和「钩子不通知」不可能同时成立；「正在 push」和「目标已
 * 删除」同时说，读的人不知道该信哪句。此前全靠调用方的 `&&` 兜着——`inSync`
 * 里那条 `!storageBlocked &&` 就是在防「存储坏了还显示已同步」。
 *
 * 现在真相收在三个小联合里（见 `./indicator`）：`delta`（本地差多少，三态）、
 * `target`（目标还在不在，三态）、`storage`（存储能不能写，三态互斥）。
 * 对外那四个字段变成它们的**只读投影**，名字 / 类型 / 语义一个没变
 * （`pendingChanges` / `targetMissing` 另留了 setter：外部会直接给引擎摆姿势，
 * 写进来也只是换个联合值，仍然是同一份真相）：
 *
 *   pendingChanges  ← delta !== "clean"      （`unknown` 也算，宁可说还没同步）
 *   targetMissing   ← target === "missing"
 *   storageBlocked  ← storage === "blocked"
 *   localChangeFallback ← storage === "hook-silent"
 *
 * 再加一个 `indicator` getter，把「指示点为什么是这个颜色」压成一支判别联合，
 * `inSync` 就是它的 `kind === "synced"`——颜色只在一个地方算，UI 不必再排一遍
 * 优先级，也就不会排出「红点配着已同步文案」这种组合。
 *
 * `status` 仍是独立的一份**操作记录**（phase / message / at / lastSyncAt /
 * 三个计数 / conflicts），没有并进联合：它记的是「上一次操作干了什么」，
 * 而上面那三个联合记的是「世界现在是什么样」，两者生命周期不同
 * （自检也会写 `status`，却不改 delta / target 的判定基准）。
 */

import {
  STORAGE_KEY_GENERAL,
  STORAGE_KEY_SYNC_CONFIG,
  STORAGE_KEY_SYNC_META,
  STORAGE_PREFIX_QUESTIONS,
  STORAGE_PREFIX_STATE,
} from "@/config";
import {
  bankFullHash,
  buildShardSnapshot,
  collectLocalBankSnapshot,
  collectLocalState,
  filesOfState,
  stableHash,
  syncableGeneralHash,
  type BankRecord,
  type CollectedState,
  type LocalFile,
} from "./collect";
import { hasPendingLocalChanges, sha1Hex } from "./pending";
import { syncConfigStore, type SyncConfigStore } from "./config.svelte";
import { GiteeClient, GiteeError, type GistSummary } from "./gitee";
import { buildRemoteState, remoteReadDamage } from "./remote";
import {
  applyResolution,
  buildSyncPlan,
  forcePullPlan,
  forcePushPlan,
} from "./planner";
import {
  GIST_GENERAL_FILE,
  actionWritesLocal,
  bankRowKey,
  normalizeGeneralSnapshot,
  shardFileName,
  type BankAction,
  type ConflictResolution,
  type GeneralSnapshot,
  type RemoteFile,
  type RemoteState,
  type SyncConfig,
  type SyncMeta,
  type SyncPlan,
  type SyncPromptState,
  type SyncStatus,
  type SyncTarget,
  type SyncTransferResult,
} from "./types";
import { activeWork } from "./activeWork.svelte";
import { debugLog } from "@/lib/debug";
import {
  applyPlanLocally,
  baselineMeta,
  nextMeta,
  pruneConflictSeen,
  remoteBankCount,
  saveConflictSeen,
  settledThisRound,
  toConflict,
} from "./localwrite";
import {
  deltaAfterCheck,
  indicatorOf,
  inSyncOf,
  localChangeFallbackOf,
  pendingChangesOf,
  storageBlockedOf,
  storageHealthFromProbe,
  targetAfterProbe,
  targetMissingOf,
  type LocalDelta,
  type StorageHealth,
  type SyncIndicator,
  type TargetState,
} from "./indicator";
import { decodePayload, encodePayload } from "./payload";
import { describeSyncResult, type SyncTransferSummary } from "./summary";
import {
  clearSyncMeta,
  hasAnyDirtyMtime,
  installStorageHook,
  isSyncableKey,
  loadSyncMeta,
  mtimeOf,
  onLocalChange,
  probeStorageHealth,
  pruneStaleMtimes,
  readLocal,
  saveSyncMeta,
} from "./storage";
import { resolveSyncTarget } from "./target";
import { savePreSyncBackup } from "./localBackup";

/**
 * 本地改动后，等这么久没有新改动就自动上传（毫秒）。
 *
 * 是**防抖**不是节流：连续答题时定时器会一直被推后，所以真正兜底的是
 * `SYNC_POLL_INTERVAL_MS`（3 分钟）与切回页面时那次检查。
 * 20 秒是刻意的：做题时每次保存进度都写 localStorage，2 秒一传太吵。
 */
const SYNC_PUSH_DEBOUNCE_MS = 20_000;

/** 前台定期检查云端更新的间隔（毫秒）。 */
const SYNC_POLL_INTERVAL_MS = 3 * 60 * 1000;

/**
 * `localStorage` 钩子不生效时的兜底检查间隔（毫秒）。
 *
 * 正常情况下用不着：写入会直接通知引擎「本地脏了」。这条只在探针发现
 * 「写得进去但钩子不通知」时启用（iOS 上踩过），代价是定期比一遍内容哈希。
 */
const SYNC_LOCAL_POLL_MS = 5000;

/** 窗口重新获得焦点时，两次检查之间至少间隔这么久（毫秒）。 */
const SYNC_FOCUS_THROTTLE_MS = 30 * 1000;

/** 跨标签页互斥锁名：同一浏览器多个标签页串行执行同步，避免竞态或重复建 Gist。 */
const SYNC_CROSS_TAB_LOCK = "quiz-app-sync-run";

/** 同步前备份的异步间隙内检测到本地写漂移时，同一轮最多重规划的次数。 */
const MAX_LOCAL_DRIFT_RETRIES = 2;

type ExecuteResult = { kind: "done"; outcome: SyncOutcome } | { kind: "stale" };

async function withCrossTabLock<T>(
  fn: (acquiredCrossTabLock: boolean) => Promise<T>,
): Promise<T> {
  if (
    typeof navigator !== "undefined" &&
    typeof navigator.locks?.request === "function"
  ) {
    return navigator.locks.request(SYNC_CROSS_TAB_LOCK, () => fn(true));
  }
  return fn(false);
}

/**
 * 非阻塞跨标签页锁（用于 `pagehide` / `visibilitychange → hidden` 退出刷盘）：
 * - 锁空闲时立即获取，阻止其他标签页在此期间并发写 Gitee；
 * - 锁已被其他标签页持有时立即放弃，绝不绕过锁发出可能覆盖最新提交的陈旧 `PATCH`。
 */
async function withCrossTabLockIfAvailable<T>(
  fn: (acquiredCrossTabLock: boolean) => Promise<T>,
): Promise<{ ran: true; value: T } | { ran: false }> {
  if (
    typeof navigator !== "undefined" &&
    typeof navigator.locks?.request === "function"
  ) {
    return navigator.locks.request(
      SYNC_CROSS_TAB_LOCK,
      { ifAvailable: true },
      async (lock) => {
        if (lock === null) return { ran: false as const };
        return { ran: true as const, value: await fn(true) };
      },
    );
  }
  return { ran: true, value: await fn(false) };
}

function maxRemoteUpdatedAtOf(meta: SyncMeta): number {
  let max = 0;
  for (const row of Object.values(meta.rows)) {
    if (row.remoteUpdatedAt > max) max = row.remoteUpdatedAt;
  }
  return max;
}

function remoteWriteOperationOf(action: BankAction): "replace" | "remove" {
  return action.kind === "remove-local" ? "remove" : "replace";
}

function remoteFingerprintOf(action: BankAction, remote: RemoteState): string {
  const remoteBank = remote.banks.get(action.bankId);
  if (remoteBank !== undefined) {
    return `${remoteBank.contentHash}:${remoteBank.progressHash}`;
  }
  return action.remoteHash ?? "";
}

function remoteWriteSignature(
  bankId: string,
  operation: "replace" | "remove",
  remoteHash: string | undefined,
): string {
  return `${bankId}\0${operation}\0${remoteHash ?? ""}`;
}

function isStickyPhase(phase: SyncStatus["phase"]): boolean {
  return phase === "conflict" || phase === "awaiting";
}

export type SyncMode = "merge" | "push" | "pull";

export interface SyncEvent {
  kind: "synced" | "conflict" | "error";
  message: string;
  result?: SyncTransferResult;
}

export interface SyncOutcome extends SyncTransferSummary {
  /** 没能自动解决的冲突（题库 hash） */
  conflicts: string[];
  /**
   * 这一轮本该写本地、但用户正在做那些题库而**暂时没写**（等他在弹窗里确认）。
   *
   * 和 `conflicts` 分开：冲突要选"留哪边"，这里只是"现在写还是等会儿"。
   */
  awaiting: string[];
}

const IDLE_OUTCOME: SyncOutcome = {
  pushed: 0,
  pulled: 0,
  newOnCloud: 0,
  newLocally: 0,
  removed: 0,
  settingsChanged: false,
  conflicts: [],
  awaiting: [],
};

export class SyncEngine {
  status: SyncStatus = $state({
    phase: "idle",
    message: "还没同步过",
    at: 0,
    lastSyncAt: 0,
    remoteCount: 0,
    remoteBanks: 0,
    conflicts: [],
  });

  /**
   * 本地和「上次同步成功的基准」差多少（`pendingChanges` 的真相）。
   *
   * 默认 `unknown`：没验证过之前一律说「还没同步」，绝不上来就报「已同步」。
   * 本地一写入就置 `dirty`（便宜），每次同步成功后按真实数据重算
   * （`computePendingChanges`）。**唯一的写入口是 `markDelta`**。
   */
  private delta: LocalDelta = $state("unknown");

  /**
   * 目标仓库还在不在（`targetMissing` 的真相）。
   *
   * `unverified` 不是「还在」：换了目标 / 清空记账之后我们并不知道那条 Gist
   * 是否还存在，只是没有证据说它没了。**唯一的写入口是 `markTarget`**。
   */
  private target: TargetState = $state("unverified");

  /**
   * 本机存储能不能写（`storageBlocked` 与 `localChangeFallback` 的真相）。
   *
   * 三态互斥：探针只会给出一种结论，「既写不进去又只是钩子不生效」在类型上
   * 就不成立。**唯一的写入口是 `markStorage`**（只在 `init` 的探针那里调）。
   */
  private storage: StorageHealth = $state("ok");

  /**
   * 本地有没有还没推上去的东西（头部那个指示点靠它区分黄/绿）。
   *
   * 只读投影：真相是 `delta`。`set` 留着是因为**外部会直接把它摆成某个值**
   * （测试按「刚打开页面 / 上次同步成功」给引擎摆姿势）——写进来也只是换个
   * `delta`，仍然只有一份真相，不存在「字段和状态各说各话」。
   */
  get pendingChanges(): boolean {
    return pendingChangesOf(this.delta);
  }

  set pendingChanges(value: boolean) {
    this.markDelta(value ? "dirty" : "clean");
  }

  /**
   * 目标那条例代码片段已经不在了（被删 / 令牌换了账号）。
   *
   * 面板靠它把那条 id 划掉、旁边标「（已被删除）」——**不写一段说明文字**。
   * 同上：只读投影，`set` 只给外部摆姿势用（`targetMissing = true` 等价于
   * 「已确认它没了」）。
   */
  get targetMissing(): boolean {
    return targetMissingOf(this.target);
  }

  set targetMissing(value: boolean) {
    this.markTarget(value ? "missing" : "unverified");
  }

  /**
   * 这台设备的本地存储写不进去（隐私模式 / 系统拦截）。
   *
   * 那不是「同步坏了」而是「进度根本存不下来」，必须让用户看见，
   * 所以指示点会因此标红（见 `indicator` 与 `AppShell`）。
   * **没有 setter**：它是探针的结论，外部改不了（改了也没有意义）。
   */
  get storageBlocked(): boolean {
    return storageBlockedOf(this.storage);
  }

  /**
   * 是否在用「定时比对本地改动」的兜底（正常设备上永远是 false）。
   *
   * iOS 上见过覆盖 `localStorage.setItem` 不生效：写入照常落盘、但钩子一声不响，
   * 于是指示点永远不变黄、也不会自动上传。这时改用 `SYNC_LOCAL_POLL_MS` 定时比内容。
   * 它和 `storageBlocked` 是同一根探针的两个互斥结论，所以共用 `storage`。
   */
  get localChangeFallback(): boolean {
    return localChangeFallbackOf(this.storage);
  }

  // ── 三个联合的写入口 ──────────────────────────────────────────────────────
  //
  // 集中在这里，是为了让「这个字段还能被谁改」只有一个答案。它们都不做判断，
  // 只负责写——判断留给调用点（探针 / 比对 / 自检），因为只有那里知道依据是什么。

  /** 记下「本地和基准差多少」。 */
  private markDelta(next: LocalDelta): void {
    this.delta = next;
  }

  /** 记下「目标仓库还在不在」。 */
  private markTarget(next: TargetState): void {
    this.target = next;
  }

  /** 记下「本机存储能不能写」（只在 `init` 的探针那里调用）。 */
  private markStorage(next: StorageHealth): void {
    this.storage = next;
  }

  private localPollTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * 用户已经答过的冲突裁决：题库 hash → 保留哪一边。
   *
   * 按题库记账而不是「一次性开关」，是因为两次同步之间可能又冒出新的冲突：
   * 一刀切会把用户没见过的冲突也顺手裁决掉，而用户只对他**看见过**的负责。
   */
  private resolutions = new Map<string, ConflictResolution>();

  /**
   * 需要用户拍板的一件事（**只有两支**，见 `SyncPromptState`）。
   *
   * 弹窗由 `SyncPromptDialog` 渲染，引擎只负责"什么时候该问"：
   *   - 真正的冲突（题目分叉、两边都改过）→ `conflict`；
   *   - 云端有本地没有的内容、要写本地，但用户**正在做**这个题库 → `remote-write`。
   *
   * 其余情况一律不弹：云端更新而用户没在做 → 直接落地；本地是超集 → 只上传。
   */
  prompt: SyncPromptState | null = $state(null);

  /**
   * 用户对「现在覆盖本地」点过头的远端写操作签名（`bankId + operation + remoteHash`）。
   *
   * 只对**当前这一轮且完全匹配该版本与操作类型**的写入有效：执行完（成功或失败）就清空，
   * 不会把更晚的新版本或从 `replace` 升级为 `remove` 的删除操作静默放行。
   */
  private approvedWrites = new Set<string>();

  /** 冲突裁决阶段用户已显式拍板的题库 ID（仅对本轮生效，finally 清空）。 */
  private approvedConflictBanks = new Set<string>();

  /**
   * 用户点了「稍后」的题库 → 当时看到的操作签名（`bankId + operation + remoteHash`）。
   *
   * 只要用户还在做这个题库且远端仍是同一版本/同一操作就不再问；
   * 若远端有了更新版本或从 `replace` 升级为 `remove`，签名失配会重新提示。
   */
  private dismissedWrites = new Map<string, string>();

  /** 关掉冲突弹窗后，同一批冲突不再每轮弹一次（签名变了才会再弹）。 */
  private dismissedConflictSignature = "";

  private running: { mode: SyncMode; task: Promise<SyncOutcome> } | null = null;
  private pendingManualFollowUp: Promise<SyncOutcome> | null = null;
  private pushTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private unlisten: Array<() => void> = [];
  private lastFocusCheck = 0;
  private listeners = new Set<(event: SyncEvent) => void>();
  /** 上一次报过的冲突 / 错误：一样就不再重复弹提示（轮询每 3 分钟一次，会刷屏） */
  private lastConflictSignature = "";
  private lastErrorSignature = "";
  /**
   * 每个题库最近一次观测到的可同步哈希（`bankFullHash`）。
   *
   * 用于在 `delta === "dirty"` 期间也识别并忽略纯设备本地字段写入
   * （如考试模式每 10 秒落盘的 `exam.activeAttempt.elapsedMs` 或刷题 `quizSession`），
   * 避免持续重置 20 秒防抖定时器导致待上传改动被饿死。
   */
  private lastObservedBankHashes = new Map<string, string>();

  /**
   * Gitee API 基地址。默认取 `giteeApiBase()`；测试里可以指向本地替身，
   * 这样同一套引擎代码能在不打真网络的情况下跑完整流程。
   */
  private readonly apiBase: string | undefined;

  /** 配置订阅的取消函数；`dispose()` 之后可以重新 `init()` 再订上。 */
  private unsubscribeConfig: (() => void) | null = null;

  constructor(
    private readonly config: SyncConfigStore = syncConfigStore,
    apiBase?: string,
  ) {
    this.apiBase = apiBase;
    // 总开关被关掉 / 重新打开时要立刻收拾内存状态（见 onConfigChanged）。
    // 这件事不依赖 DOM，所以放在构造函数里——测试里造一个引擎就能用。
    this.watchConfig();
  }

  private watchConfig(): void {
    if (this.unsubscribeConfig !== null) return;
    this.unsubscribeConfig = this.config.subscribe((config) =>
      this.onConfigChanged(config),
    );
  }

  // ── 生命周期 ──────────────────────────────────────────────────────────────

  /** 装上钩子。可重复调用（幂等）。 */
  init(): void {
    if (typeof window === "undefined") return;

    // 探针要在注册自己的监听**之前**跑：它自己会写一次探针键，
    // 否则会被当成「本地改动」。
    const health = probeStorageHealth();
    this.markStorage(storageHealthFromProbe(health));
    if (health === "silent") this.watchLocalChangesByPolling();
    if (health === "blocked") {
      console.warn(
        "[sync] 这台设备写不了 localStorage：做题进度不会保存，云同步也无法工作",
      );
    }

    installStorageHook();
    this.watchConfig();

    // 「上次同步」是盘上的事实（`quiz_app_sync_meta`），重开页面先把它读进来，
    // 别等这一轮同步跑完才显示
    this.status = {
      ...this.status,
      lastSyncAt: loadSyncMeta().lastSyncedAt,
    };

    this.unlisten.push(
      onLocalChange((key) => {
        // 仅仅切换 `activeBank` 也会写 `quiz_app_general`：它是设备本地字段，
        // 若可同步部分相对基准没变，就不该把同步点标黄或排队上传。
        if (key === STORAGE_KEY_GENERAL && this.delta === "clean") {
          const baseline = loadSyncMeta().generalBaseline;
          if (baseline !== null) {
            const raw = readLocal(STORAGE_KEY_GENERAL);
            if (raw !== null) {
              try {
                const current = normalizeGeneralSnapshot(JSON.parse(raw));
                if (
                  syncableGeneralHash(current) === syncableGeneralHash(baseline)
                ) {
                  return;
                }
              } catch {
                // 解析失败时保守标记为 dirty
              }
            }
          }
        }
        // 仅改写设备本地字段（如 `quizSession` 或考试中每 10s 落盘的 `exam.activeAttempt`）
        // 且该题库可同步部分相对最近一次观测值（或同步基准）未变时，无论当前 `delta` 为
        // `clean` 还是 `dirty`，均直接忽略：既不误标脏，也不重置已有 20s 防抖定时器。
        if (key.startsWith(STORAGE_PREFIX_STATE)) {
          const bankId = key.slice(STORAGE_PREFIX_STATE.length);
          const snapshot = collectLocalBankSnapshot(bankId);
          if (snapshot !== null) {
            const currentHash = bankFullHash(snapshot);
            const baselineHash =
              this.lastObservedBankHashes.get(bankId) ??
              loadSyncMeta().rows[bankRowKey(bankId)]?.remoteHash;
            if (baselineHash !== undefined && currentHash === baselineHash) {
              this.lastObservedBankHashes.set(bankId, currentHash);
              return;
            }
            this.lastObservedBankHashes.set(bankId, currentHash);
          } else {
            this.lastObservedBankHashes.delete(bankId);
          }
        } else if (key.startsWith(STORAGE_PREFIX_QUESTIONS)) {
          const bankId = key.slice(STORAGE_PREFIX_QUESTIONS.length);
          const snapshot = collectLocalBankSnapshot(bankId);
          if (snapshot !== null) {
            this.lastObservedBankHashes.set(bankId, bankFullHash(snapshot));
          } else {
            this.lastObservedBankHashes.delete(bankId);
          }
        }
        // 本地一有写入就先标成「还没同步」（这里不做全量比对：每次答题都会
        // 走到这儿，扫一遍所有题库太贵）。同步成功之后再按真实数据重算。
        this.markDelta("dirty");
        this.schedulePush();
      }),
    );

    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      this.maybeCheckOnFocus();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        this.maybeCheckOnFocus();
      } else if (document.visibilityState === "hidden") {
        void this.flushOnExit();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    this.unlisten.push(() =>
      document.removeEventListener("visibilitychange", onVisibilityChange),
    );

    window.addEventListener("focus", onVisible);
    this.unlisten.push(() => window.removeEventListener("focus", onVisible));

    const onPageHide = () => {
      void this.flushOnExit();
    };
    window.addEventListener("pagehide", onPageHide);
    this.unlisten.push(() =>
      window.removeEventListener("pagehide", onPageHide),
    );

    const onOnline = () => {
      void this.run("merge");
    };
    window.addEventListener("online", onOnline);
    this.unlisten.push(() => window.removeEventListener("online", onOnline));

    // 跨标签页协调：另一标签页新建 Gist / 改配置 / 同步完写账本时，本标签页立刻感知
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === STORAGE_KEY_SYNC_CONFIG) {
        this.config.reloadIfChanged();
        return;
      }
      if (event.key === STORAGE_KEY_SYNC_META) {
        const meta = loadSyncMeta();
        this.lastObservedBankHashes.clear();
        this.status = { ...this.status, lastSyncAt: meta.lastSyncedAt };
        if (this.isOn() && this.running === null) {
          this.markDelta(deltaAfterCheck(this.computePendingChanges()));
        }
        return;
      }
      if (isSyncableKey(event.key) && this.isOn() && this.running === null) {
        this.markDelta(deltaAfterCheck(this.computePendingChanges()));
      }
    };
    window.addEventListener("storage", onStorage);
    this.unlisten.push(() => window.removeEventListener("storage", onStorage));

    this.setStatus(this.isOn() ? "idle" : "disabled", this.idleMessage());
    if (this.isOn()) {
      this.startPollTimer();
      // 装在钩子之后按真实数据算一次：应用启动时那几次写入（配置规范化 / 迁移）
      // 不该被当成「有改动没同步」——比的是内容，不是 mtime。
      this.markDelta(deltaAfterCheck(this.computePendingChanges()));

      // 打开 / 刷新页面就先对一次账（这就是「每次打开网页都会自动检查」）。
      // 只在真的配好了（令牌 + 自动同步）时才跑，免得白白发请求。
      if (this.config.value.token.length > 0 && this.config.value.autoSync) {
        void this.run("merge");
      }
    }
  }

  private startPollTimer(): void {
    if (this.pollTimer !== null) return;
    this.pollTimer = setInterval(() => {
      if (!this.isOn()) return;
      if (document.visibilityState !== "visible") return;
      void this.run("merge");
    }, SYNC_POLL_INTERVAL_MS);
  }

  private stopPollTimer(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  dispose(): void {
    for (const off of this.unlisten) off();
    this.unlisten = [];
    this.unsubscribeConfig?.();
    this.unsubscribeConfig = null;
    if (this.localPollTimer !== null) clearInterval(this.localPollTimer);
    this.localPollTimer = null;
    if (this.pushTimer !== null) clearTimeout(this.pushTimer);
    this.pushTimer = null;
    this.lastObservedBankHashes.clear();
    this.stopPollTimer();
  }

  /**
   * 指示点为什么是这个颜色——把上面那三个联合 + `status` 压成**一支**。
   *
   * 优先级在 `indicatorOf` 里定（红 → 黄 → 绿），这里只负责把事实递过去。
   * 之所以做成投影而不是再存一份：任何一份副本都要回答「什么时候同步它」，
   * 而那正是原来四个布尔各说各话的来源。
   */
  get indicator(): SyncIndicator {
    return indicatorOf({
      phase: this.status.phase,
      message: this.status.message,
      conflicts: this.status.conflicts,
      delta: this.delta,
      target: this.target,
      storage: this.storage,
    });
  }

  /**
   * 「现在和云端一致吗」——头部指示点用。
   *
   * 只有 `indicator` 落在 `synced` 这一支才算：正在跑 / 报错 / 离线 / 有冲突 /
   * 目标没了 / 存储写不进去 / 还有没推上去的改动，各是一支，谁也盖不住谁。
   */
  get inSync(): boolean {
    return inSyncOf(this.indicator);
  }

  /** 订阅同步结果（UI 用来弹提示）。 */
  subscribe(listener: (event: SyncEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ── 对外动作 ──────────────────────────────────────────────────────────────

  /**
   * 本地改动后的防抖上传。云同步关掉、或关掉自动同步时是空操作。
   *
   * 先看一眼「本地到底动过没有」（`mtime > 0`）：**拉取也会触发一次写入**，
   * 而拉取是清掉 mtime 的（见 `applyRemoteValue`），于是刚拉下来的题库不会被
   * 当成「本地改动」再传一遍。白跑一轮事小，把别的设备的改动捎带着推回去事大。
   */
  schedulePush(options: { force?: boolean } = {}): void {
    if (!this.isOn()) return;
    if (!this.config.value.autoSync) return;
    // `force`：调用方已经用**内容哈希**确认过"本地确实有没推上去的东西"了
    // （只有兜底轮询那条路）。那时**不能再过 mtime 这道门**——因为那道门正是
    // 失效的那个机制：iOS 上包装过的 `setItem` 没生效 ⇒ 一个 mtime 都没记下
    // ⇒ 这里永远早退 ⇒ 兜底轮询**只能把指示灯变黄，永远排不上上传**
    //（文档里写的"脏了就标黄并排队上传"，后半句是死的；审计复现：
    // 5 秒后 pendingChanges=true 但同步次数 0，25 秒后仍是 0）。
    if (!options.force && !this.hasLocalDirtyKeys()) return;
    if (this.pushTimer !== null) clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      // 页面在后台时先不动，等重新可见时那次检查一并处理
      if (document.visibilityState !== "visible") return;
      void this.run("merge");
    }, SYNC_PUSH_DEBOUNCE_MS);
  }

  /**
   * 本地有没有「真的被本机改过」的可同步键（含纯 `removeItem` 删除的键）。
   *
   * 判据是 mtime：`installStorageHook` 只给**真实写入/删除**记时间，拉取走
   * `applyPlanLocally` 并顺手 `clearMtime`。
   */
  private hasLocalDirtyKeys(): boolean {
    return hasAnyDirtyMtime();
  }

  /** 双向同步（默认入口；若已有同步在跑且期间产生了新改动，结束后自动补跑一轮，即使 autoSync 关闭）。 */
  sync(): Promise<SyncOutcome> {
    return this.run("merge", { manual: true });
  }

  /**
   * 立即刷盘上传（跳过 20 秒防抖）：用于完成学习轮、完成复习、退出会话等节点。
   *
   * 安全守卫统一收敛在此处：未启用、关闭自动同步、未配令牌、存在未裁决冲突
   * 或本地相对基准无实际改动时，一律为空操作且不发网络请求。
   */
  flush(): Promise<SyncOutcome> {
    return this.flushInternal({ keepalive: false });
  }

  /**
   * 页面隐藏 / 卸载时尽最大可能触发上传（`visibilitychange → hidden` / `pagehide`）。
   *
   * 与 `flush()` 共用全部状态守卫；额外为 `GiteeClient` 开启 `keepalive: true`
   * （仅当请求体 ≤ 60 KiB 时生效，超限自动回退普通 fetch），并通过非阻塞
   * `navigator.locks`（`ifAvailable: true`）协调跨标签页并发，另一标签页持锁时直接跳过。
   */
  flushOnExit(): Promise<SyncOutcome> {
    return this.flushInternal({ keepalive: true });
  }

  private flushInternal(options: { keepalive: boolean }): Promise<SyncOutcome> {
    if (!this.isOn()) return Promise.resolve(IDLE_OUTCOME);
    if (!this.config.value.autoSync) return Promise.resolve(IDLE_OUTCOME);
    if (this.config.value.token.length === 0) {
      return Promise.resolve(IDLE_OUTCOME);
    }
    if (this.status.phase === "conflict") {
      return Promise.resolve(IDLE_OUTCOME);
    }
    if (this.pushTimer !== null) {
      clearTimeout(this.pushTimer);
      this.pushTimer = null;
    }
    if (this.running === null && !this.hasPendingChangesForFlush()) {
      return Promise.resolve(IDLE_OUTCOME);
    }
    if (options.keepalive && this.running === null) {
      const task = withCrossTabLockIfAvailable((acquiredCrossTabLock) =>
        this.runOnce("merge", acquiredCrossTabLock, { keepalive: true }),
      )
        .then((res) => (res.ran ? res.value : IDLE_OUTCOME))
        .finally(() => {
          if (this.running?.task === task) this.running = null;
        });
      this.running = { mode: "merge", task };
      return task;
    }
    return this.run("merge", { manual: true });
  }

  private hasPendingChangesForFlush(): boolean {
    if (this.delta === "clean" && !this.hasLocalDirtyKeys()) return false;
    const hasPending = this.computePendingChanges();
    if (!hasPending) {
      this.markDelta("clean");
    }
    return hasPending;
  }

  /** 强制上传：本地覆盖云端，包括冲突的题库。 */
  pushLocal(): Promise<SyncOutcome> {
    return this.run("push");
  }

  /** 强制下载：云端覆盖本地，包括冲突的题库。 */
  pullRemote(): Promise<SyncOutcome> {
    return this.run("pull");
  }

  /** 为单个冲突题库记录裁决（保留本地 / 保留云端），然后重跑一轮同步。 */
  resolveConflict(
    bankId: string,
    kind: ConflictResolution,
  ): Promise<SyncOutcome> {
    return this.applyConflictResolutions([[bankId, kind]]);
  }

  /** 冲突时选择「保留本地」（只针对面板上列出来的那些题库）。 */
  keepLocal(): Promise<SyncOutcome> {
    return this.resolveConflicts("keepLocal");
  }

  /** 冲突时选择「保留云端」（只针对面板上列出来的那些题库）。 */
  keepRemote(): Promise<SyncOutcome> {
    return this.resolveConflicts("keepRemote");
  }

  /**
   * 重新打开此前点击「稍后」而挂起的远端更新确认弹窗。
   *
   * 清空 `dismissedWrites` 并重跑一轮 `merge`：若用户仍在做该题库且远端
   * 仍有待落地更新，会重新弹出 `SyncPromptDialog`；若已不在做，则直接落地。
   */
  async reopenPendingPrompt(): Promise<SyncOutcome> {
    this.dismissedWrites.clear();
    const running = this.running?.task ?? null;
    if (running !== null) await running.catch(() => {});
    return this.run("merge");
  }

  /**
   * 「云端有更新，现在覆盖本地」——用户点了「立即更新」。
   *
   * 只对当前弹窗里那一个题库生效。随后重跑一轮：`runOnce` 看到它在
   * `approvedWrites` 里就跳过"用户正在做"的让路判断，直接把云端那份写下来。
   *
   * 返回这一轮的 outcome（UI 不需要它，测试与调用方要等它落完）。
   */
  async acceptRemoteWrite(): Promise<SyncOutcome> {
    const prompt = this.prompt;
    if (prompt?.kind !== "remote-write") return IDLE_OUTCOME;
    this.prompt = null;
    // 若此刻正好有后台同步在跑，先等它结束，避免其 finally 清空 approvedWrites
    const running = this.running?.task ?? null;
    if (running !== null) await running.catch(() => {});
    this.approvedWrites.add(
      remoteWriteSignature(prompt.bankId, prompt.operation, prompt.remoteHash),
    );
    return this.run("merge");
  }

  /**
   * 关掉弹窗（「稍后」/ 点遮罩 / Esc）。
   *
   * - 冲突：记住这批冲突的签名，不再每轮弹；红点与设置面板里的选择项照旧留着。
   * - 远端覆盖：记住这个题库当时看到的操作签名，用户还在做它期间不再重复询问同一版本。
   */
  dismissPrompt(): void {
    const prompt = this.prompt;
    if (prompt === null) return;
    if (prompt.kind === "conflict") {
      this.dismissedConflictSignature = prompt.signature;
    } else {
      this.dismissedWrites.set(
        prompt.bankId,
        remoteWriteSignature(
          prompt.bankId,
          prompt.operation,
          prompt.remoteHash,
        ),
      );
    }
    this.prompt = null;
  }

  /** 批量裁决当前面板列出的所有冲突题库。 */
  private resolveConflicts(kind: ConflictResolution): Promise<SyncOutcome> {
    const entries = this.status.conflicts.map(
      (conflict) => [conflict.bankId, kind] as const,
    );
    return this.applyConflictResolutions(entries);
  }

  /**
   * 记下用户的选择，然后**重新**跑一次同步。
   *
   * 如果此刻正好有一次同步在跑，必须先等它结束再写入裁决表与批准表：
   *   1. 避免在途同步在 `approvedConflictBanks` 尚未写入时抢先消费 `resolutions`；
   *   2. 避免在途同步的 `finally` 把刚登记的 `approvedConflictBanks` 顺手清空，
   *      导致「保留云端」又被"你正在做题"拦一次。
   */
  private async applyConflictResolutions(
    entries: ReadonlyArray<readonly [string, ConflictResolution]>,
  ): Promise<SyncOutcome> {
    const running = this.running?.task ?? null;
    if (running !== null) await running.catch(() => {});

    for (const [bankId, kind] of entries) {
      this.resolutions.set(bankId, kind);
    }

    // 连同此前已裁决但尚未落地的题库一起登记，避免逐库裁决最后一库时前序选择被拦。
    for (const bankId of this.resolutions.keys()) {
      this.approvedConflictBanks.add(bankId);
    }

    return this.run("merge");
  }

  /**
   * 清理同步弹窗与未执行的冲突裁决等瞬态 UI 状态（例如恢复同步前备份后）。
   */
  clearTransientUiState(): void {
    this.prompt = null;
    this.resolutions.clear();
    this.approvedWrites.clear();
    this.approvedConflictBanks.clear();
    this.dismissedWrites.clear();
    this.dismissedConflictSignature = "";
  }

  /**
   * 盯上一条已有的 Gist（用户在设置里选的）。
   *
   * **会清掉同步记账**：换了云端就等于换了基准，旧的「每个题库同步到哪」
   * 对新云端没有意义；留着还会把整包数据判成冲突。
   */
  selectGist(gistId: string, gistUrl = ""): void {
    this.config.update({ gistId: gistId.trim(), gistUrl: gistUrl.trim() });
    this.clearSyncState("已选定目标仓库");
  }

  /** 丢弃本地记的 Gist ID，下次同步重新建一条云端（不动旧的）。 */
  forgetGist(): void {
    this.config.update({ gistId: "", gistUrl: "" });
    this.clearSyncState("已断开目标仓库");
  }

  /**
   * 把盘上的同步记账（`quiz_app_sync_meta`）也删掉，并把内存状态复位。
   *
   * 「清空配置」走这条：清完记账之后配置本身由面板整个删掉（
   * `syncConfigStore.clear()` 连 localStorage 的键都不留）。**令牌、本地题库与
   * 进度一概不动**——这里只清「上次同步到哪」这本账。
   */
  clearSyncState(message: string): void {
    this.resetSessionState();
    // 「第一次看到冲突」的记录就在这本记账里，跟着一起删掉了
    clearSyncMeta();
    this.status = {
      phase: this.isOn() ? "idle" : "disabled",
      message,
      at: Date.now(),
      lastSyncAt: 0,
      remoteCount: 0,
      remoteBanks: 0,
      conflicts: [],
    };
  }

  /**
   * 列出账号里的代码片段，供用户挑一条来同步。
   *
   * 需要先有令牌（用草稿令牌也行，所以这里收一个可选参数）。
   */
  async listGists(token?: string): Promise<GistSummary[]> {
    const draft = token?.trim();
    const config = draft
      ? { ...this.config.value, token: draft }
      : this.config.value;
    const { target, error } = resolveSyncTarget(config, this.apiBase);
    if (!target) throw new Error(error ?? "同步配置不完整");
    return await new GiteeClient(target).listGists();
  }

  /**
   * 连接自检：令牌能用吗、云端在不在、里面有几个题库。
   *
   * `draftToken` 是**编辑态里还没保存**的令牌。传了它就完全按草稿走：
   * 不发请求之前先不动配置、也不碰引擎状态——「没点保存就不该生效」，
   * 否则用户在编辑框里试一下就等于把令牌存下来了。
   */
  async testConnection(draftToken?: string): Promise<{
    ok: boolean;
    message: string;
    fileCount: number;
    bankCount: number;
  }> {
    const isDraft = draftToken !== undefined;
    const draft = draftToken?.trim();
    const stickyBefore = isStickyPhase(this.status.phase);
    const canTouchStatus = !isDraft && this.running === null && !stickyBefore;
    if (canTouchStatus) this.setStatus("checking", "正在检查连接…");
    /**
     * 两种自检**不是一回事**：
     *
     *   - 展示模式（不传草稿）：验令牌 **+ 当前目标仓库**还在不在 —— 平时就看这个；
     *   - 编辑模式（传草稿令牌）：**只验令牌**（`gistId: ""`，走列表接口）。
     *
     * 编辑模式绝不能带上旧的 gistId：目标被删的时候，用户正是要换一条，
     * 如果这时候还要求旧目标合法，他就会卡在「测试不通过 → 选不了新的 → 存不了」
     * ——等于把钥匙锁在门里面。
     */
    const { target, error } = this.resolveTarget(
      isDraft ? { token: draft ?? "", gistId: "" } : undefined,
    );
    if (!target) {
      const errMsg = error ?? "同步配置不完整";
      if (canTouchStatus) this.setStatus("error", errMsg);
      return { ok: false, message: errMsg, fileCount: 0, bankCount: 0 };
    }

    const client = new GiteeClient(target);
    const result = await client.ping();
    let bankCount = 0;

    // 只有「查当前目标」的那种自检才有资格改这个状态位：
    // 草稿自检压根没看目标，不能把它清掉
    if (!isDraft) {
      this.markTarget(targetAfterProbe(result.missingTarget !== true));
    }

    if (result.ok && result.gist) {
      // 顺手数一下云端有几个题库（同一份响应里就有全部文件内容，不用再请求）
      const remote = buildRemoteState(
        await this.readRemoteFiles(result.gist.files),
      );
      bankCount = remote.banks.size;

      // 令牌与 Gist 都通的情况下顺手回填 id 与它的网页地址。
      // 草稿模式不回填：那些值还没被用户保存过。
      if (!isDraft) {
        const patch: { gistId?: string; gistUrl?: string } = {};
        if (client.id !== this.config.value.gistId) patch.gistId = client.id;
        if (!this.config.value.gistUrl && result.gist.htmlUrl) {
          patch.gistUrl = result.gist.htmlUrl;
        }
        if (Object.keys(patch).length > 0) this.patchConfig(patch);
      }
    }

    const message = result.ok
      ? result.fileCount > 0
        ? `连接正常 · 云端 ${bankCount} 个题库`
        : "连接正常 · 云端为空"
      : (result.error ?? "连接失败");

    // 若并发有一轮 sync 正在跑，不覆写引擎状态（避免把 syncing 盖回 idle）；
    // 若当前处于 conflict / awaiting，只刷新远端计数，绝不把待处理状态与冲突列表抹成 idle。
    if (!isDraft && this.running === null) {
      if (isStickyPhase(this.status.phase)) {
        this.status = {
          ...this.status,
          at: Date.now(),
          remoteCount: result.fileCount,
          remoteBanks: bankCount,
        };
      } else {
        this.status = {
          phase: result.ok ? "idle" : "error",
          message,
          at: Date.now(),
          // 自检不是同步：别让「上次同步」跟着跳（用户会以为它偷偷同步了一次）
          lastSyncAt: this.status.lastSyncAt,
          remoteCount: result.fileCount,
          remoteBanks: bankCount,
          conflicts: [],
        };
      }
    }
    return { ok: result.ok, message, fileCount: result.fileCount, bankCount };
  }

  /**
   * 删掉云端某条代码片段。
   *
   * 面板上每条候选右边那个垃圾桶走这里。删的 id 由调用方给（用户可能正在看
   * 另一条）；`draftToken` 是编辑态里还没保存的令牌——列表就是用它列出来的，
   * 删除也得用同一个，否则第一次配置时（配置里还没有令牌）根本删不动。
   */
  async deleteGist(gistId: string, draftToken?: string): Promise<void> {
    const id = gistId.trim();
    if (!id) return;
    const draft = draftToken?.trim();
    const { target, error } = this.resolveTarget(
      draft ? { token: draft } : undefined,
    );
    if (!target) throw new Error(error ?? "同步配置不完整");
    await new GiteeClient({ ...target, gistId: id }).deleteGist();
  }

  // ── 内部实现 ──────────────────────────────────────────────────────────────

  /** 云同步的总开关是否打开。关掉后自动同步与轮询都不跑。 */
  private isOn(): boolean {
    return this.config.value.enabled;
  }

  /** 还没同步过时状态行该显示什么（配好了就不该再出现「点测试连接开始」）。 */
  private idleMessage(): string {
    if (!this.config.value.enabled) return "云同步已关闭";
    if (this.config.value.token.length === 0) return "请先测试连接";
    return "还没同步过";
  }

  /** 只读解析同步目标，不修改引擎状态（供草稿自检 / 删除 Gist 使用）。 */
  private resolveTarget(override?: Partial<SyncConfig>): {
    target: SyncTarget | null;
    error?: string;
  } {
    const config = override
      ? { ...this.config.value, ...override }
      : this.config.value;
    return resolveSyncTarget(config, this.apiBase);
  }

  private ensureTarget(override?: Partial<SyncConfig>): SyncTarget | null {
    const { target, error } = this.resolveTarget(override);
    if (!target) {
      this.setStatus("error", error ?? "同步配置不完整");
      return null;
    }
    return target;
  }

  private setStatus(phase: SyncStatus["phase"], message: string): void {
    this.status = { ...this.status, phase, message, at: Date.now() };
  }

  /**
   * 写回配置——**除非配置已经被清空了**。
   *
   * 同步 / 自检跑到一半时用户可能点了「清空配置」（它会连 localStorage 的键一起删）。
   * 那一下必须算数：一个在飞的请求不能把刚删掉的键又写回来。
   * 判据用「开关关着且令牌是空的」——那正是 `clear()` 之后的形状，
   * 而「只是关掉开关」的人令牌还在，回填 gistUrl 这类操作照旧。
   */
  private patchConfig(patch: Partial<SyncConfig>): void {
    if (!this.isOn() && this.config.value.token.length === 0) return;
    this.config.update(patch);
  }

  private emit(event: SyncEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (e) {
        console.warn("Sync event listener failed:", e);
      }
    }
  }

  /**
   * 配置变了。
   *
   * 关键的一条：**总开关一关，内存里的同步状态就立刻清干净**——冲突提示、
   * 待裁决、错误信息、排队中的防抖上传。不然会出现「云同步都关了，侧边栏还在
   * 提示有待处理冲突」这种自相矛盾的状态。
   *
   * 注意这里清的是**内存状态**：盘上的 `quiz_app_sync_meta`（「上次同步到哪」的
   * 基准线）与 mtime 都留着——它们是下次打开同步时判断「谁改过」的依据，删掉
   * 只会让下次同步把一切都当成没同步过。要彻底忘掉云端用「清空配置 / 断开云端」，
   * 那条路（`forgetGist`）会连记账一起清掉。
   *
   * 重新打开时按「打开页面」的规格对一次账：冲突如果还在，会重新报出来。
   */
  private onConfigChanged(config: SyncConfig): void {
    if (!config.enabled) {
      this.clearDisabledState();
      return;
    }

    // 之前是关着的（状态还停在 disabled）→ 这是「重新打开」，先对一次账
    if (this.status.phase !== "disabled") return;
    this.setStatus("idle", this.idleMessage());
    if (typeof window !== "undefined") {
      this.startPollTimer();
    }
    this.markDelta(deltaAfterCheck(this.computePendingChanges()));
    if (config.token.length > 0 && config.autoSync) void this.run("merge");
  }

  /** 单调递增的同步代际号：关闭开关 / 切换或遗忘 Gist 时递增，使在途请求失效不再写盘或污染账本。 */
  private runEpoch = 0;

  /** 复位所有会话期内存状态（`selectGist` / `clearSyncState` / `clearDisabledState` 唯一出口）。 */
  private resetSessionState(): void {
    this.runEpoch += 1;
    this.markTarget("unverified");
    if (this.pushTimer !== null) {
      clearTimeout(this.pushTimer);
      this.pushTimer = null;
    }
    this.resolutions.clear();
    this.prompt = null;
    this.approvedWrites.clear();
    this.approvedConflictBanks.clear();
    this.dismissedWrites.clear();
    this.dismissedConflictSignature = "";
    this.lastConflictSignature = "";
    this.lastErrorSignature = "";
    this.lastObservedBankHashes.clear();
  }

  /** 关掉总开关：把内存里的同步状态清空（盘上的基准线不动）。 */
  private clearDisabledState(): void {
    this.stopPollTimer();
    this.resetSessionState();

    this.status = {
      phase: "disabled",
      message: "云同步已关闭",
      at: Date.now(),
      lastSyncAt: this.status.lastSyncAt,
      remoteCount: 0,
      remoteBanks: 0,
      conflicts: [],
    };
  }

  /**
   * 钩子不生效时的兜底：定时比一遍「本地和上次同步的基准对不对得上」。
   *
   * 平时用不到（正常浏览器写入就会通知）。只在 `probeStorageHealth()` 报
   * `silent` 时装上，见 `SYNC_LOCAL_POLL_MS` 的说明。
   */
  private watchLocalChangesByPolling(): void {
    // 这里不再记 `localChangeFallback = true`：探针的结论在 `init` 里已经一次
    // 记进 `storage`（`hook-silent`），再写一遍就成了两个可以各写各的字段。
    if (this.localPollTimer !== null) return;
    console.warn("[sync] localStorage 钩子不生效，改用定时比对本地改动");
    this.localPollTimer = setInterval(() => {
      this.pollLocalChanges();
    }, SYNC_LOCAL_POLL_MS);
  }

  /** 兜底轮询的一次检查：本地脏了就标黄并排队上传。 */
  private pollLocalChanges(): void {
    if (!this.isOn()) return;
    if (document.visibilityState !== "visible") return;
    if (!this.computePendingChanges()) return;
    this.markDelta("dirty");
    // 已经按内容哈希确认过脏了，绕开 mtime 那道门（见 `schedulePush`）
    this.schedulePush({ force: true });
  }

  private maybeCheckOnFocus(): void {
    if (!this.isOn()) return;
    if (!this.config.value.autoSync) return;
    const now = Date.now();
    if (now - this.lastFocusCheck < SYNC_FOCUS_THROTTLE_MS) return;
    this.lastFocusCheck = now;
    void this.run("merge");
  }

  /**
   * 串行化：
   * - 后台自动 `merge` 复用在跑的那一轮；
   * - 显式手动 `sync()`（`manual: true`）撞上正在跑的任务时：
   *   若运行结束时本地仍有未同步改动（或撞上的是非 `merge` 模式），则立刻补跑一轮
   *   （即使 `autoSync` 关闭）；若已经完全同步，则直接复用本轮结果不发多余请求；
   * - 显式 `push` / `pull` 若撞上正在跑的其它模式，则等其结束后顺序执行。
   */
  private run(
    mode: SyncMode,
    options: { manual?: boolean } = {},
  ): Promise<SyncOutcome> {
    if (this.running) {
      if (mode === "merge" && options.manual) {
        if (this.pendingManualFollowUp !== null)
          return this.pendingManualFollowUp;
        const previous = this.running.task;
        const previousMode = this.running.mode;
        const followUp = previous
          .catch(() => IDLE_OUTCOME)
          .then((outcome) => {
            this.pendingManualFollowUp = null;
            if (!this.isOn()) return outcome;
            if (
              previousMode !== "merge" ||
              ((this.status.phase === "idle" ||
                this.status.phase === "awaiting") &&
                this.computePendingChanges())
            ) {
              return this.run("merge");
            }
            return outcome;
          });
        this.pendingManualFollowUp = followUp;
        return followUp;
      }
      if (this.running.mode === mode || mode === "merge") {
        return this.running.task;
      }
      const previous = this.running.task;
      return previous.catch(() => IDLE_OUTCOME).then(() => this.run(mode));
    }
    const task = withCrossTabLock((acquiredCrossTabLock) =>
      this.runOnce(mode, acquiredCrossTabLock),
    ).finally(() => {
      if (this.running?.task === task) this.running = null;
    });
    this.running = { mode, task };
    return task;
  }

  /** 收集本地文件，顺便清掉已删除键留下的 mtime。 */
  private collectLocal(): CollectedState {
    pruneStaleMtimes();
    return collectLocalState(mtimeOf);
  }

  /**
   * 把 Gitee 的文件内容解成 `RemoteFile`。
   *
   * 哈希算在**解码后的内容**上，不是压缩后的字符串上——因为要和本地快照的
   * `stableHash` 比，两侧必须是同一套口径（不然「内容其实一样」永远比不出来，
   * 就会退化成只看 mtime，而 mtime 会把「应用启动时规范化了配置」误判成改动）。
   *
   * 解不出来的文件（不是我们的格式）回落到对原始字符串取哈希：那种文件本来就
   * 只该被跳过，哈希只用来判断「云端这份变没变」。
   */
  private async readRemoteFiles(
    files: Map<string, string>,
  ): Promise<RemoteFile[]> {
    const result = await Promise.all(
      [...files].map(async ([name, content]): Promise<RemoteFile> => {
        const json = await decodePayload(content);
        let hash: string;
        if (json === null) {
          hash = await sha1Hex(content);
        } else {
          try {
            hash = stableHash(JSON.parse(json));
          } catch {
            hash = await sha1Hex(content);
          }
        }
        return { name, hash, json };
      }),
    );
    result.sort((a, b) => (a.name < b.name ? -1 : 1));
    return result;
  }

  private isRunStale(epoch: number): boolean {
    return epoch !== this.runEpoch || !this.isOn();
  }

  private async runOnce(
    mode: SyncMode,
    acquiredCrossTabLock = false,
    options: { keepalive?: boolean } = {},
  ): Promise<SyncOutcome> {
    // 拿到跨标签页锁后再核对一次盘上配置：若另一标签页刚建完 Gist 或改了开关，立刻同步过来
    if (acquiredCrossTabLock) {
      this.config.reloadIfChanged();
    }
    // 总开关关着就什么都不做。别指望调用方都记得判断：`online` 事件、
    // 组件里的按钮、还有关开关那一瞬间已经排上队的防抖任务都会走到这里。
    if (!this.isOn()) {
      this.setStatus("disabled", "云同步已关闭");
      return IDLE_OUTCOME;
    }
    const epoch = this.runEpoch;

    this.setStatus(
      "syncing",
      mode === "merge"
        ? "正在同步…"
        : mode === "push"
          ? "正在上传…"
          : "正在下载…",
    );

    try {
      const target = this.ensureTarget();
      if (!target) return IDLE_OUTCOME;

      const client = new GiteeClient(target, { keepalive: options.keepalive });

      // ── 还没有云端：建一条，把本地推上去 ──
      if (!client.id) {
        const local = this.collectLocal();
        debugLog("sync:run", `${mode} · 本地 ${local.banks.size} 个题库`);
        if (local.banks.size === 0 && !local.generalHasEdits) {
          this.setStatus("idle", "本地暂无题库");
          return IDLE_OUTCOME;
        }
        const files = filesOfState(local);
        const gist = await client.createGist(await this.encodeAll(files));
        if (this.isRunStale(epoch)) return IDLE_OUTCOME;
        // 刚建出来的这条当然还在
        this.markTarget("alive");
        this.patchConfig({ gistId: gist.id, gistUrl: gist.htmlUrl });
        // 基准线写失败要出声：云端已经建好了，但账本没记上，下一轮会以为
        // "还是第一次同步"——轻则白建一条 Gist，重则两边的题库列表对不上。
        const firstMetaSaved = saveSyncMeta(
          baselineMeta(local, gist.updatedAt),
        );
        const outcome: SyncOutcome = {
          ...IDLE_OUTCOME,
          pushed: local.banks.size,
          // 云端刚建出来，这些题库对它来说全是「新增」
          newOnCloud: local.banks.size,
        };
        if (firstMetaSaved) {
          this.finishStatus(outcome, gist.files.size, local.banks.size, {
            syncedMessage: "已备份到云端",
            alwaysEmit: true,
          });
        } else {
          // 账本没记上就不能报「已同步」：下一轮会以为"还是第一次同步"，
          // 轻则白建一条 Gist，重则两边的题库列表对不上。
          const message = "本地存储不可写，同步记账失败";
          this.setStatus("error", message);
          this.emit({ kind: "error", message });
        }
        return outcome;
      }

      const gist = await client.getGist();
      if (this.isRunStale(epoch)) return IDLE_OUTCOME;
      debugLog(
        "sync:remote",
        gist
          ? `云端 ${gist.files.size} 个文件`
          : "404：目标仓库不存在，整轮跳过（不会进入判定）",
      );
      if (!gist) {
        // 目标没了：卡片上会把那条 id 划掉标「已被删除」，这里只留一句给通知用的话
        this.markTarget("missing");
        this.setStatus("error", "目标仓库不存在");
        return IDLE_OUTCOME;
      }
      this.markTarget("alive");
      // 老版本只存过 id，顺手把网页地址补上（避免自己拼用户名拼错）
      if (!this.config.value.gistUrl && gist.htmlUrl) {
        this.patchConfig({ gistUrl: gist.htmlUrl });
      }

      const remote = buildRemoteState(await this.readRemoteFiles(gist.files));
      if (this.isRunStale(epoch)) return IDLE_OUTCOME;

      // ── 远端有读不出来的文件 → **整轮停手**，一个字节都不动 ──
      //
      // 读不出来 ≠ 没有：某个分片解不开时，它里面的题库在 `remote.banks` 里根本
      // 不存在，判定会当成「云端删掉了」推出 `deleteLocal`，于是本地题库连题目带
      // 还没同步的进度一起被删掉（提示还写着「删除 1」，用户看不出是数据损坏）。
      // `_general.json` 解不开更糟：会被当成「云端没有 general」，拿空壳合并之后
      // 再把空壳推上去，两边的设置一起变成 `{}`。
      //
      // 三种模式都拦：`push` / `pull` 是用户显式要求覆盖，但"覆盖一个读不出来的
      // 文件"同样是在销毁看不见的数据，宁可让他先看清楚。
      const damage = remoteReadDamage(remote);
      if (damage !== null) {
        const what = [
          damage.general ? GIST_GENERAL_FILE : null,
          ...damage.shards,
        ].filter((name): name is string => name !== null);
        this.setStatus("error", "云端文件无法解析，已中止同步");
        this.emit({
          kind: "error",
          message: `云端文件无法解析，已中止同步（${what.join("、")}）`,
        });
        return IDLE_OUTCOME;
      }

      // 读回的 Gist `updated_at` 严格早于账本中已知的同 Gist 最新时间（例如 CDN /
      // 读写一致性延迟返回了 PATCH 之前的旧快照）：拒绝用明显陈旧的云端数据覆盖本地。
      if (mode === "merge" && gist.updatedAt > 0) {
        const knownRemoteUpdatedAt = maxRemoteUpdatedAtOf(loadSyncMeta());
        if (knownRemoteUpdatedAt > 0 && gist.updatedAt < knownRemoteUpdatedAt) {
          debugLog(
            "sync:remote",
            `跳过陈旧 Gist 快照（updatedAt=${gist.updatedAt} < known=${knownRemoteUpdatedAt}）`,
          );
          const hasPending = this.computePendingChanges();
          this.markDelta(deltaAfterCheck(hasPending));
          this.setStatus("idle", "云端快照陈旧，已跳过");
          if (hasPending && this.pushTimer === null) {
            this.schedulePush({ force: true });
          }
          return IDLE_OUTCOME;
        }
      }

      for (let attempt = 0; attempt <= MAX_LOCAL_DRIFT_RETRIES; attempt += 1) {
        // 拿到并解包远端之后再同步采集本地：消除 `getGist()` 网络耗时期间继续答题
        // 导致的旧快照竞态，让请求飞行期间的新进度直接在本轮识别为 `upload`。
        const local = this.collectLocal();
        debugLog("sync:run", `${mode} · 本地 ${local.banks.size} 个题库`);
        const meta = loadSyncMeta();

        let plan =
          mode === "push"
            ? forcePushPlan(local, remote)
            : mode === "pull"
              ? forcePullPlan(local, remote)
              : buildSyncPlan({ local, remote, meta });

        // ── 冲突裁决 ──
        //
        // 只要还有**没裁决**的冲突，这一轮就什么都不做：不拉、不推、不改本地
        // （所以也不会碰任何会话状态），只把冲突摆到弹窗 / 面板上问用户。
        // 早期版本会「冲突的题库不动、其余照常同步」，于是其它题库被拉下来之后
        // 冲突提示跟着一次整页刷新没了，用户看到的就是「还没选就自己刷过去了」。
        // 宁可停一轮，也不能让用户的选择落空。
        if (mode === "merge" && plan.conflicts.length > 0) {
          // 把用户已经答过的那些裁决应用上去；用户没答过的仍然是 conflict
          plan = applyResolution(plan, this.resolutions, {
            local,
            remote,
            meta,
          });
          if (plan.conflicts.length > 0) {
            this.reportConflict(
              plan.conflicts,
              gist.files.size,
              remote.banks.size,
              gist.updatedAt,
            );
            // 裁决表**留着**：用户对「题库一」的选择不能因为这一轮又冒出
            // 「题库二」的新冲突而作废，等他答完题库二，两者一起生效。
            return {
              ...IDLE_OUTCOME,
              conflicts: plan.conflicts.map((conflict) => conflict.bankId),
            };
          }
        }

        // ── 云端要写本地，但用户正在做这个题库 → 先问一句 ──
        //
        // 判定完全来自计划里的 `kind`（`actionWritesLocal`），不再看 mtime：
        // 只有 download / remove-local 会碰本机进度。上传（`upload`）
        // 无论用户是否在做都不需要问——它对本地是只读的。
        //
        // 这一轮**不执行**（连别的题库也不动）：和冲突同一条规矩，宁可停一轮，
        // 也不要让"用户刚点的立即更新"和"别处已经写了一半"混在一起。
        if (mode === "merge") {
          this.pruneDismissedWrites();
          const busyWrites = plan.actions.filter((action) => {
            if (
              !actionWritesLocal(action) ||
              !activeWork.isBusy(action.bankId)
            ) {
              return false;
            }
            if (this.approvedConflictBanks.has(action.bankId)) return false;
            const sig = remoteWriteSignature(
              action.bankId,
              remoteWriteOperationOf(action),
              remoteFingerprintOf(action, remote),
            );
            return !this.approvedWrites.has(sig);
          });
          const needsPrompt = busyWrites.filter((action) => {
            const sig = remoteWriteSignature(
              action.bankId,
              remoteWriteOperationOf(action),
              remoteFingerprintOf(action, remote),
            );
            return this.dismissedWrites.get(action.bankId) !== sig;
          });
          if (needsPrompt.length > 0) {
            this.reportRemoteWrite(
              needsPrompt,
              remote,
              gist.files.size,
              remote.banks.size,
            );
            return {
              ...IDLE_OUTCOME,
              awaiting: needsPrompt.map((action) => action.bankId),
            };
          }
          // 用户已经点了「稍后」：这一轮**什么都不写**（包括别的题库）。
          // 必须显式切回 `awaiting`，不能让 phase 停留在 `syncing` 卡死指示点。
          if (busyWrites.length > 0) {
            this.status = {
              ...this.status,
              phase: "awaiting",
              message: "云端有更新待确认",
              at: Date.now(),
              remoteCount: gist.files.size,
              remoteBanks: remote.banks.size,
              conflicts: [],
            };
            return {
              ...IDLE_OUTCOME,
              awaiting: busyWrites.map((action) => action.bankId),
            };
          }
        }

        const execResult = await this.execute({
          mode,
          client,
          local,
          plan,
          remote,
          meta,
          remoteUpdatedAt: gist.updatedAt,
          remoteFileCount: gist.files.size,
          epoch,
        });
        if (this.isRunStale(epoch)) return IDLE_OUTCOME;
        if (execResult.kind === "stale") {
          debugLog(
            "sync:run",
            "同步前备份期间本地状态已变化，重新规划本轮同步",
          );
          continue;
        }

        // 这一轮真的执行完了，裁决才算用掉。留着的话，同一个题库以后**再次**
        // 两边都改过时会被上一次的答案悄悄裁决掉——用户没见过那次冲突。
        this.resolutions.clear();
        return execResult.outcome;
      }

      // 连续重试期间本地仍在高频变更：绝不拿过时计划覆盖本地，稍后重试
      const hasPending = this.computePendingChanges();
      this.markDelta(deltaAfterCheck(hasPending));
      this.setStatus("idle", "本地正在更新，稍后重试同步");
      if (hasPending && this.pushTimer === null) {
        this.schedulePush({ force: true });
      }
      return IDLE_OUTCOME;
    } catch (error) {
      if (this.isRunStale(epoch)) return IDLE_OUTCOME;
      debugLog(
        "sync:error",
        error instanceof Error
          ? `${error.name}: ${error.message}`
          : String(error),
      );
      return this.fail(error);
    } finally {
      // 同意覆盖只对**这一轮**有效：执行完（无论成败）就作废，
      // 否则下一次同步会替用户把新的覆盖也预先答应了。
      this.approvedWrites.clear();
      this.approvedConflictBanks.clear();
    }
  }

  /** 把本地文件编码成 Gitee 的文件表（并发压缩）。 */
  private async encodeAll(
    local: readonly LocalFile[],
  ): Promise<Record<string, string>> {
    const entries = await Promise.all(
      local.map(
        async (file) =>
          [file.name, await encodePayload(file.snapshot)] as const,
      ),
    );
    return Object.fromEntries(entries);
  }

  /**
   * 检查在异步 `savePreSyncBackup()` 期间，本轮即将写盘的目标（题库或 general）
   * 是否已被本地新写入改动，或有待写题库新进入活跃作答态。
   */
  private hasLocalWriteDrift(
    plan: SyncPlan,
    plannedLocal: CollectedState,
    freshLocal: CollectedState,
    remote: RemoteState,
  ): boolean {
    if (
      plan.generalChangedLocal &&
      freshLocal.generalHash !== plannedLocal.generalHash
    ) {
      return true;
    }
    for (const action of plan.actions) {
      if (!actionWritesLocal(action)) continue;
      const before = plannedLocal.banks.get(action.bankId);
      const after = freshLocal.banks.get(action.bankId);
      if (
        before?.contentHash !== after?.contentHash ||
        before?.progressHash !== after?.progressHash
      ) {
        return true;
      }
      if (
        activeWork.isBusy(action.bankId) &&
        !this.approvedConflictBanks.has(action.bankId)
      ) {
        const sig = remoteWriteSignature(
          action.bankId,
          remoteWriteOperationOf(action),
          remoteFingerprintOf(action, remote),
        );
        if (!this.approvedWrites.has(sig)) return true;
      }
    }
    return false;
  }

  /**
   * 执行计划。顺序固定：**先拉取 → 再删云端垃圾 → 最后按「拉取之后」的本地
   * 状态重建分片上传**。
   *
   * 最后一步的顺序是关键：推上去的必须是应用完拉取之后重新收集的内容。
   * 拿同步开始时那份旧快照去推，就会把刚拉下来的东西又推回旧版本
   * （线上踩过：新设备拿空壳 general 覆盖了云端的题库列表）。
   */
  private async execute(ctx: {
    mode: SyncMode;
    client: GiteeClient;
    local: CollectedState;
    plan: SyncPlan;
    remote: RemoteState;
    meta: SyncMeta;
    remoteUpdatedAt: number;
    remoteFileCount: number;
    epoch: number;
  }): Promise<ExecuteResult> {
    const { mode, client, local, plan, remote, meta, epoch } = ctx;
    if (this.isRunStale(epoch)) return { kind: "done", outcome: IDLE_OUTCOME };
    const now = Date.now();
    // 走到这里说明**所有**冲突都已裁决（没裁决的在上一步就 return 了），
    // 所以不会出现「一边有冲突一边还在写数据」的情况。
    const outcome: SyncOutcome = { ...IDLE_OUTCOME };
    /** 账本有没有记成功。失败时收尾**不能用成功状态盖掉那个错误**（见第 ⑤ 步）。 */
    let metaWritten = true;

    // ── ⓪ 远程即将改写本地前，自动留一份同步前存档供全局设置回退 ──
    const willOverwriteLocal =
      plan.generalChangedLocal ||
      plan.actions.some((action) => actionWritesLocal(action));
    if (willOverwriteLocal) {
      await savePreSyncBackup(new Date(now));
      if (this.isRunStale(epoch)) {
        return { kind: "done", outcome: IDLE_OUTCOME };
      }
      // 闭合 `savePreSyncBackup` 异步压缩窗口的 TOCTOU 竞态：若用户在备份期间
      // 交卷 / 修改了待写题库或开始作答，放弃用陈旧计划覆盖本地，交由外层重规划。
      if (
        mode === "merge" &&
        this.hasLocalWriteDrift(plan, local, this.collectLocal(), remote)
      ) {
        return { kind: "stale" };
      }
    }

    // ── ①② 原子落盘本地变更（先删释放配额 → 写下载题库 → 最后写 general；失败自动回滚）──
    //
    // `upload` / `in-sync` 在这里什么都不做：上传对本地只读。
    // 若中途发生 QuotaExceededError，`applyPlanLocally` 会完整回滚并抛出，
    // 绝不留下 `general.library` 指向缺失题库的半截状态，也不会继续污染云端。
    applyPlanLocally({ plan, remote });
    this.lastObservedBankHashes.clear();

    // ── ③④ 按「拉取之后」的本地状态重建上传分片，并与待回收远端文件合并成单次原子 PATCH ──
    //
    // 单独维护 `settledBanks` / `settledGeneral`：只记录本轮**真实与云端对齐**的
    // 快照。绝不能直接拿 `after` 去记账——如果异步间隙里用户又答了新题但该分片
    // 本轮并未上传，把 `after` 写进基准会让下一轮误判「本地没改、云端变了」而
    // 用云端旧进度覆盖本地。
    let fileCount = ctx.remoteFileCount;
    let remoteUpdatedAt = ctx.remoteUpdatedAt;

    const settledBanks = new Map<
      string,
      Pick<BankRecord, "shard" | "contentHash" | "snapshot">
    >();
    for (const action of plan.actions) {
      if (action.kind === "in-sync") {
        const aligned = local.banks.get(action.bankId);
        if (aligned !== undefined) settledBanks.set(action.bankId, aligned);
      } else if (action.kind === "download") {
        const aligned = remote.banks.get(action.bankId);
        if (aligned !== undefined) settledBanks.set(action.bankId, aligned);
      }
    }

    const after = this.collectLocal();
    const remoteDeletes = new Set<string>(plan.deleteRemoteFiles);
    const uploads: Record<string, string> = {};
    const pendingUploadedBanks = new Map<string, BankRecord>();
    for (const index of plan.pushShards) {
      const name = shardFileName(index);
      const banks = [...after.banks.values()].filter(
        (bank) => bank.shard === index,
      );
      if (banks.length === 0) {
        // 飞行期间该分片唯一题库被本机删除：若云端存在该分片则一并删除，避免残留孤儿分片
        if (remote.files.some((file) => file.name === name)) {
          remoteDeletes.add(name);
        }
        continue;
      }
      const snapshot = buildShardSnapshot(banks);
      const remoteFile = remote.files.find((file) => file.name === name);
      // 内容没变就不传（同片的别的题库可能刚好把内容凑回原样），此时云端即与 `banks` 一致
      if (
        remoteFile !== undefined &&
        stableHash(snapshot) === remoteFile.hash
      ) {
        for (const bank of banks) settledBanks.set(bank.bankId, bank);
        continue;
      }
      uploads[name] = await encodePayload(snapshot);
      for (const bank of banks) pendingUploadedBanks.set(bank.bankId, bank);
    }

    let uploadedGeneral: GeneralSnapshot | null = null;
    if (plan.generalPush) {
      uploadedGeneral = after.general;
      uploads[GIST_GENERAL_FILE] = await encodePayload(uploadedGeneral);
    }

    // 删除与上传合入同一份 PATCH（同文件名以上传为准，绝不互相覆盖）
    const patch: Record<string, string | null> = {};
    for (const name of remoteDeletes) {
      patch[name] = null;
    }
    for (const [name, content] of Object.entries(uploads)) {
      patch[name] = content;
    }

    if (Object.keys(patch).length > 0) {
      const gist = await client.patchFiles(patch);
      if (this.isRunStale(epoch)) {
        return { kind: "done", outcome: IDLE_OUTCOME };
      }
      fileCount = gist.files.size;
      if (gist.updatedAt > 0) remoteUpdatedAt = gist.updatedAt;
      for (const [bankId, bank] of pendingUploadedBanks) {
        settledBanks.set(bankId, bank);
      }
    }

    if (this.isRunStale(epoch)) return { kind: "done", outcome: IDLE_OUTCOME };

    const settledGeneral: GeneralSnapshot =
      uploadedGeneral !== null
        ? uploadedGeneral
        : plan.generalChangedLocal
          ? plan.general
          : (remote.general ?? local.general);

    // ── ⑤ 记基准线 ──
    //
    // 写不进去必须**说出来**：账本写失败 ⇒ `computePendingChanges` 一直读到旧行
    // ⇒ 指示灯永远黄、每轮基于陈旧基准重规划，而"内容没变就不传"又让这一轮什么
    // 都不做 ⇒ 静默空转。数据这一轮已经落好了，所以不是"失败"，但要明确告诉用户
    // 本地存储有问题。
    const metaSaved = saveSyncMeta(
      nextMeta({
        previous: meta,
        settled: { general: settledGeneral, banks: settledBanks },
        plan,
        remoteUpdatedAt,
        now,
      }),
    );
    if (!metaSaved) {
      metaWritten = false;
      this.setStatus("error", "本地存储不可写，同步记账失败");
      this.emit({
        kind: "error",
        message: "本地存储不可写，同步记账失败（可能空间已满）",
      });
    }

    // 这一轮到底动了什么——四个数互斥：新题库只算「新增」，不算「上传 / 下载」。
    // 冲突冻住的分片不算（`settledThisRound`），和基准线的写法保持一致。
    for (const action of plan.actions) {
      if (!settledThisRound(plan, action)) continue;
      switch (action.kind) {
        case "upload":
          outcome.pushed += 1;
          // 云端原来没有这个题库 = 这台设备新导入的
          if (action.remoteHash === undefined) outcome.newOnCloud += 1;
          break;
        case "download":
          outcome.pulled += 1;
          // 本地原来没有 = 别的设备新导入的
          if (action.localHash === undefined) outcome.newLocally += 1;
          break;
        case "remove-local":
        case "remove-remote":
          outcome.removed += 1;
          break;
        case "in-sync":
        case "conflict":
          break;
      }
    }
    outcome.settingsChanged = plan.settingsChanged;

    // ── ⑥ 收尾 ──
    //
    // 这里**没有整页刷新**：落盘走的是 `applyRemoteValue`，它会广播键名，
    // 持有内存副本的（两个会话 / 题库仓库 / 全局设置）各自重读。
    // 以前那一版在这里 `location.reload()`，正在答题的人会看到页面自己跳一下，
    // 作答草稿与滚动位置一起丢——用暴力掩盖缺失的通道。
    // 数据这一轮已经落好了，但**账本没记上**——那就不能报「已同步」：
    // 指示点会一直黄、下一轮还会基于陈旧基准重规划，得让用户看到"本地存储满了"。
    if (metaWritten)
      this.finishStatus(outcome, fileCount, remoteBankCount(plan));
    return { kind: "done", outcome };
  }

  private finishStatus(
    outcome: SyncOutcome,
    remoteCount: number,
    remoteBanks: number,
    options: { syncedMessage?: string; alwaysEmit?: boolean } = {},
  ): void {
    // 走到这里说明这一轮正常收尾了：按真实数据重算「还有没有没推上去的东西」
    this.lastObservedBankHashes.clear();
    const hasPending = this.computePendingChanges();
    this.markDelta(deltaAfterCheck(hasPending));
    if (!hasPending && this.pushTimer !== null) {
      // 本轮同步已把本地改动推干净，清掉先前排队的防抖定时器，避免 20s 后无意义再查一次
      clearTimeout(this.pushTimer);
      this.pushTimer = null;
    } else if (hasPending && this.pushTimer === null) {
      // 同步执行期间本地若又产生了新改动，而先前的防抖定时器恰好在 `running` 期间
      // 被复用消耗掉了，则补排一次上传，避免改动干等 3 分钟定时轮询。
      this.schedulePush({ force: true });
    }

    const summary = describeSyncResult(outcome);

    this.status = {
      phase: "idle",
      message: summary,
      at: Date.now(),
      lastSyncAt: Date.now(),
      remoteCount,
      remoteBanks,
      conflicts: [],
    };
    this.lastConflictSignature = "";
    this.lastErrorSignature = "";
    // 这一轮正常收尾 = 该做的都做了：之前挂着的「要不要覆盖」和「这批冲突」
    // 都失效了（冲突已裁决 / 用户已确认 / 不再需要）。
    this.prompt = null;
    this.dismissedConflictSignature = "";

    // 「设置也动了」也算同步出了结果——否则拖一下顺序同步完，事件里什么都不报
    if (
      options.alwaysEmit ||
      outcome.pushed > 0 ||
      outcome.pulled > 0 ||
      outcome.removed > 0 ||
      outcome.settingsChanged
    ) {
      this.emit({
        kind: "synced",
        message: options.syncedMessage ?? summary,
        result: { pushed: outcome.pushed, pulled: outcome.pulled },
      });
    }
  }

  /**
   * 「稍后」只对"用户还在做这个题库"这段时间有效。
   *
   * 一旦他离开了（屏上没题了），下一次同步就该按「云端更新、用户没在用」
   * 静默落地——所以这里把已经不在做的那些从"别再问"的名单里摘掉。
   * 不做这一步的话，用户点过一次「稍后」，之后每次开始做题都会静默跳过更新。
   */
  private pruneDismissedWrites(): void {
    for (const bankId of [...this.dismissedWrites.keys()]) {
      if (!activeWork.isBusy(bankId)) this.dismissedWrites.delete(bankId);
    }
  }

  /**
   * 云端要写本地，但用户正在做这个题库：停下来问一句。
   *
   * **什么都不执行**（连同别的题库也不动）：和冲突同一条规矩——宁可停一轮，
   * 也不要把"用户还没确认的覆盖"和"别处已经写了一半"混在一起。
   * 所以这里既不动 `lastSyncAt`，也不重算 delta（本地确实还没同步）。
   */
  private reportRemoteWrite(
    actions: readonly BankAction[],
    remote: RemoteState,
    remoteCount: number,
    remoteBanks: number,
  ): void {
    const action = actions[0];
    const operation = remoteWriteOperationOf(action);

    this.prompt = {
      kind: "remote-write",
      bankId: action.bankId,
      name: action.name,
      operation,
      remoteHash: remoteFingerprintOf(action, remote),
    };
    this.status = {
      ...this.status,
      phase: "awaiting",
      message: "云端有更新，等你确认",
      at: Date.now(),
      remoteCount,
      remoteBanks,
      conflicts: [],
    };
  }

  /**
   * 进入冲突状态：冲突的题库谁都不动，等用户在面板里选择。
   *
   * 冲突的单位是**题库**（不是分片文件），提示里直接写题库名。
   * 同一个冲突反复出现时不重复弹提示——轮询每 3 分钟一次，会刷屏。
   *
   * `remoteAt` 是云端快照的最后改动时间（Gist 的 `updated_at`）：面板上
   * 「上传时间」那行小字用它，让用户知道云端那份是什么时候传上去的。
   */
  private reportConflict(
    conflicts: readonly BankAction[],
    remoteCount: number,
    remoteBanks: number,
    remoteAt: number,
  ): void {
    const signature = conflicts
      .map((conflict) => conflict.bankId)
      .sort()
      .join(",");

    // 第一次看见这个题库冲突时记下时间，之后每一轮对账都不再改它——
    // 否则用户一边答题，面板上那个时间就一边往前跑，等于什么都没说。
    //
    // 记录就在同步记账（`quiz_app_sync_meta` 的 `conflicts` 段）里，每次现读现写：
    // 它是**盘上的事实**，不另存一份内存副本——副本只会多出「什么时候同步它」
    // 这个问题（见过一次：副本类型对不上，关同步开关时直接抛异常）。
    const now = Date.now();
    const seen = pruneConflictSeen(loadSyncMeta());
    let added = false;
    for (const conflict of conflicts) {
      if (seen[conflict.bankId] === undefined) {
        seen[conflict.bankId] = now;
        added = true;
      }
    }
    if (added) saveConflictSeen(seen);

    this.status = {
      phase: "conflict",
      message: `${conflicts.length} 个题库存在冲突`,
      at: now,
      // 冲突这一轮什么都没写，当然也不算「同步过」
      lastSyncAt: this.status.lastSyncAt,
      remoteCount,
      remoteBanks,
      conflicts: conflicts.map((conflict) =>
        toConflict(conflict, seen[conflict.bankId], remoteAt),
      ),
    };

    if (signature !== this.lastConflictSignature) {
      this.lastConflictSignature = signature;
      this.emit({
        kind: "conflict",
        message: `${conflicts.length} 个题库存在冲突`,
      });
    }

    // 弹窗只在**第一次看到这批冲突**时出现；用户关掉之后靠红点与设置面板，
    // 直到这批冲突变了（新冲突冒出来 / 旧的解决了）才会再弹。
    // 轮询每 3 分钟一次，不这么做就是每 3 分钟糊用户一脸。
    if (signature !== this.dismissedConflictSignature) {
      this.prompt = {
        kind: "conflict",
        conflicts: this.status.conflicts,
        signature,
      };
    }
  }

  private fail(error: unknown): SyncOutcome {
    // 同步失败（离线 / 网络异常 / 接口报错）时清空尚未落地的冲突裁决，
    // 防止用户继续学习后重新联网时被过期的「保留云端 / 保留本地」静默覆盖。
    this.resolutions.clear();
    const navigatorOffline =
      typeof navigator !== "undefined" && navigator.onLine === false;
    const isNetworkError =
      error instanceof GiteeError && error.kind === "network";
    const offline = navigatorOffline || isNetworkError;
    const message =
      error instanceof GiteeError
        ? error.message
        : error instanceof Error
          ? error.message
          : String(error);

    this.status = {
      ...this.status,
      phase: offline ? "offline" : "error",
      message: navigatorOffline ? "当前离线" : message,
      at: Date.now(),
      ...(offline ? { conflicts: [] } : {}),
    };
    if (!offline && message !== this.lastErrorSignature) {
      this.lastErrorSignature = message;
      this.emit({ kind: "error", message });
    }
    console.warn("Sync failed:", error);
    return IDLE_OUTCOME;
  }

  /**
   * 本地和「上次同步成功的基准」比，有没有对不上的地方。
   *
   * 比的是**内容哈希**而不是 mtime：应用启动时会把配置 / 进度原样重写一遍，
   * mtime 永远是新鲜的，只看 mtime 会让指示点一直黄着。
   * 只在同步收尾时调用（要遍历一遍本地题库，不适合每次写入都跑）。
   */
  private computePendingChanges(): boolean {
    return hasPendingLocalChanges(loadSyncMeta(), collectLocalState(mtimeOf));
  }
}

/** 应用级单例。 */
export const syncEngine = new SyncEngine();
