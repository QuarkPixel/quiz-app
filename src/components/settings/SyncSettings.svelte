<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { LazyComponent } from "@/lib/lazyComponent.svelte";
  import { slide } from "svelte/transition";
  import { EASE_OUT } from "@/config/motion";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import { Label } from "$lib/components/ui/label";
  import { Switch } from "$lib/components/ui/switch";
  import Identicon from "../Identicon.svelte";
  import { preloadIdenticon } from "$lib/identicon";
  import { cn, formatErrorMessage, prefersReducedMotion } from "$lib/utils";
  import { formatAbsoluteTime, formatRelativeTime } from "$lib/time";
  import IconCloud from "@tabler/icons-svelte/icons/cloud";
  import IconCloudOff from "@tabler/icons-svelte/icons/cloud-off";
  import IconCloudCheck from "@tabler/icons-svelte/icons/cloud-check";
  import IconCloudUp from "@tabler/icons-svelte/icons/cloud-up";
  import IconDatabasePlus from "@tabler/icons-svelte/icons/database-plus";
  import IconEdit from "@tabler/icons-svelte/icons/edit";
  import { toastStore } from "@/features/toast.svelte";
  import { appSound, playSettingToggle } from "@/sound";
  import SyncEditForm from "./SyncEditForm.svelte";
  import SyncMoreSettings from "./SyncMoreSettings.svelte";
  import SyncPreSyncBackupRow from "./SyncPreSyncBackupRow.svelte";
  import {
    getPreSyncBackupMeta,
    restorePreSyncBackup,
    type PreSyncBackupMeta,
  } from "@/features/sync/localBackup";
  import { syncConfigStore } from "@/features/sync/config.svelte";
  import { syncEngine } from "@/features/sync/engine.svelte";
  import { toneOf } from "@/features/sync/indicator";
  import { collectLocalState, filesOfState } from "@/features/sync/collect";
  import { maskToken } from "@/features/sync/target";
  import { describeSyncResult } from "@/features/sync/summary";
  import SyncConflictPanel from "./SyncConflictPanel.svelte";
  import { mtimeOf } from "@/features/sync/storage";
  import {
    IDLE_DRAFT,
    NEW_GIST,
    beginEditing,
    beginProbe,
    beginTest,
    clearProbe,
    dropGist,
    editText,
    failTest,
    initialDraft,
    isTesting,
    pickGist,
    savedState,
    settleProbe,
    settleTest,
    type TokenDraft,
  } from "@/features/sync/draft";
  import IconArrowUpRight from "@tabler/icons-svelte/icons/arrow-up-right";
  import IconHelp from "@tabler/icons-svelte/icons/help";
  import IconRosetteDiscountCheckFilled from "@tabler/icons-svelte/icons/rosette-discount-check-filled";

  /**
   * 「测试连接」成功后，绿勾在展示页停留多久（毫秒）。
   * 编辑态不受它影响（那边一直留着，直到改令牌 / 保存 / 取消）。
   */
  const SYNC_VERIFIED_FLASH_MS = 2000;

  /** 总开关：直接派生自 store，避免本地副本漂移。 */
  const enabled = $derived(syncConfigStore.value.enabled);
  /**
   * 令牌那一块的整块状态：常规 / 编辑中 / 验证中 / 验过 / 验失败。
   *
   * 以前是 `editing` + `draftToken` + `testState` + `gists` + `pickedId` 五个
   * 字段拼的，「验过」和「有列表」各自能单独变，靠一个 `verified` 派生 getter
   * 兜着。现在只有 `verified` 那一支带列表与选中项，形状见 `draft.ts`。
   */
  let panel = $state<TokenDraft>(IDLE_DRAFT);

  const autoSync = $derived(syncConfigStore.value.autoSync);
  /**
   * 除「验令牌」之外的云操作：删除 / 同步 / 覆盖。
   *
   * 验令牌**不在**这里：它有两种（编辑态验草稿、常规态验已存的配置），各自
   * 都是 `panel` 的一个状态。放这儿就是同一个事实记两遍——以前
   * `busy === "test"` 与「正在验」说的就是同一件事。
   */
  let busy = $state<"" | "delete" | "merge" | "push" | "pull">("");

  let guideOpen = $state(false);

  /**
   * 说明抽屉是**按需加载**的（统一走 `LazyComponent`）。
   *
   * 它写着一份很长的说明，还带着 `vaul-svelte`（抽屉组件，约 26 kB + 5 kB CSS）
   * ——而这些只有真的点开「说明」才用得上，没必要跟着面板一起进主包。
   */
  const guideDrawerLoader = new LazyComponent<{ open: boolean }>(
    () => import("./SyncGuideDrawer.svelte"),
    {
      onError: (message) => {
        guideOpen = false;
        toastStore.show("加载失败", message, "destructive");
      },
    },
  );

  $effect(() => {
    if (!guideOpen) return;
    void guideDrawerLoader.load();
  });
  /**
   * 相对时间的「心跳」。
   *
   * 面板只在弹窗打开时挂载，所以这一个每秒一次的定时器代价可以忽略；
   * 它只是让「20 秒前」真的会往前走，而不是打开时算一次就冻住。
   */
  let now = $state(Date.now());

  /** 「更多设置」展开：自动同步、强制覆盖与同步前备份收在里面。 */
  let detailsOpen = $state(false);

  let preSyncBackup = $state<PreSyncBackupMeta | null>(null);
  let preSyncBackupSeq = 0;

  function refreshPreSyncBackup(): void {
    const seq = ++preSyncBackupSeq;
    void getPreSyncBackupMeta().then((meta) => {
      if (destroyed || seq !== preSyncBackupSeq) return;
      preSyncBackup = meta;
    });
  }

  $effect(() => {
    refreshPreSyncBackup();
    return syncEngine.subscribe(() => {
      refreshPreSyncBackup();
    });
  });

  async function handleRestorePreSyncBackup(): Promise<void> {
    try {
      const summary = await restorePreSyncBackup();
      if (!summary) {
        preSyncBackup = null;
        toastStore.show("暂无可恢复的同步前备份", undefined, "destructive");
        return;
      }
      syncEngine.clearTransientUiState();
      appSound.play("data-imported");
      toastStore.show(
        "已恢复同步前备份",
        `已恢复 ${summary.totalBanks} 个题库与全局设置。`,
        "success",
      );
    } catch (e) {
      toastStore.show(
        "恢复同步前备份失败",
        e instanceof Error ? e.message : "未知错误",
        "destructive",
      );
    }
  }

  /** 顶部「目标仓库」卡片里那张 identicon 的边长（px），比列表里的稍大一点。 */
  const CARD_ICON_SIZE = 40;

  const status = $derived(syncEngine.status);
  const savedGistId = $derived(syncConfigStore.value.gistId);

  /**
   * 这次编辑是不是「第一次配置」。
   *
   * 以前是一个 `firstEdit` 字段，在每一处写令牌的地方手工跟着改。它其实恒等于
   * 「本地还没存过令牌」：保存时写入令牌、清空时抹掉令牌，两条路径都自然对齐。
   * 唯一对不上的地方是 `setEnabled(false)`（它把 `firstEdit` 置回 false 而令牌
   * 还是空的），可那一刻开关是关的、整块面板都不渲染，看不出来。
   *
   * 改成派生之后就不会再漏改：首次编辑不显示「取消」「清空配置」。
   */
  const firstTime = $derived(syncConfigStore.value.token.length === 0);

  /** 编辑态：草稿区露出来了（`idle` 之外都是）。 */
  const editing = $derived(panel.kind !== "idle");

  /** 有请求在飞：按钮全禁掉（验令牌那两种也算）。 */
  const anyBusy = $derived(busy !== "" || isTesting(panel));

  /**
   * 云端的题库数量。
   *
   * 直接读引擎状态，**不要**在挂载时拷一份到本地 `$state`——那样这份数字
   * 只在打开面板那一刻是对的，后台同步完也不会更新（线上表现：永远显示 0）。
   */
  const remoteBankCount = $derived(status.remoteBanks);

  /**
   * 目标仓库那张卡片里，状态是不是正常的。
   *
   * 只看引擎状态，**不掺编辑态的自检结果**——两条信息各自一个 DOM，
   * 否则「令牌有效 · 账号里共 2 条…」会跟着退出编辑态一起漏到卡片上来。
   */
  const statusOk = $derived(toneOf(syncEngine.indicator) !== "danger");

  /**
   * 卡片第二行：**只有**「上次同步 …」。
   *
   * 刻意不显示 `status.message`：出错交给**通知**（全局 toast）和页头那颗红点，
   * 卡片只放结构化的事实（目标是谁、上次同步什么时候、两边多少题库）。
   */
  const cardNote = $derived(
    status.lastSyncAt
      ? `上次同步：${formatRelativeTime(status.lastSyncAt, now)}`
      : "还没同步过",
  );

  /** 悬停时给绝对时间（相对时间适合扫一眼，真要对时间点还得看它）。 */
  const cardNoteTitle = $derived(
    status.lastSyncAt ? formatAbsoluteTime(status.lastSyncAt) : undefined,
  );

  /**
   * 展示页那个小按钮的「刚刚验过」：成功时图标换成绿勾，两秒后自己变回去。
   *
   * 编辑态那个按钮不走这套——它的绿勾要一直留着，直到改令牌或者保存。
   */
  let justVerified = $state(false);
  let revertTimer: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;

  function flashVerified(): void {
    if (destroyed) return;
    justVerified = true;
    if (revertTimer !== null) clearTimeout(revertTimer);
    revertTimer = setTimeout(() => {
      if (destroyed) return;
      justVerified = false;
      revertTimer = null;
    }, SYNC_VERIFIED_FLASH_MS);
  }

  onDestroy(() => {
    destroyed = true;
    if (revertTimer !== null) {
      clearTimeout(revertTimer);
      revertTimer = null;
    }
  });

  // 本地的规模（题库数 + 大概多大）：操作完成后算一次就够，不必跟随每次写入重算
  let localBytes = $state(0);
  let localBankCount = $state(0);
  function refreshLocalBytes(): void {
    const state = collectLocalState(mtimeOf);
    localBankCount = state.banks.size;
    localBytes = filesOfState(state).reduce(
      (sum, file) => sum + JSON.stringify(file.snapshot).length,
      0,
    );
  }
  let unsubscribe: (() => void) | null = null;

  /**
   * 「打开云同步」= 头像引擎的加载触发点。
   *
   * `@dicebear/core` + 样式约 190 kB（gzip 28 kB），只有这一块会用到它；
   * 所以等这一块真的露出来（开关打开 / 面板打开且同步开着）再拉，首页和刷题
   * 界面一点都不用背。这里只预热，画不画由 `<Identicon>` 自己决定。
   */
  $effect(() => {
    if (enabled) void preloadIdenticon();
  });

  onMount(() => {
    refreshLocalBytes();
    const ticker = setInterval(() => (now = Date.now()), 1000);
    // 没有已存令牌就直接进编辑态（首次配置的下一步只能是填令牌）
    panel = initialDraft(syncConfigStore.value.token);

    unsubscribe = syncEngine.subscribe((event) => {
      if (event.kind === "synced") {
        // 常规态那个自检结果过期了；编辑态那份草稿不动（见 `clearProbe`）
        panel = clearProbe(panel);
        refreshLocalBytes();
      } else if (event.kind === "conflict") {
        toastStore.show("发现同步冲突", event.message, "destructive");
      } else if (event.kind === "error") {
        toastStore.show("同步失败", event.message, "destructive");
      }
    });
    return () => {
      clearInterval(ticker);
      unsubscribe?.();
    };
  });

  // ── 开关 ────────────────────────────────────────────────────────────────

  function setEnabled(next: boolean): void {
    syncConfigStore.update({ enabled: next });
    playSettingToggle(next);
    // 打开：没有令牌就直接进编辑态。关掉：草稿与自检结果一起作废，
    // 否则再打开会看到上次那半截。
    panel = next ? initialDraft(syncConfigStore.value.token) : IDLE_DRAFT;
  }

  // ── 编辑态 ──────────────────────────────────────────────────────────────

  /**
   * 进编辑态（点铅笔图标「修改配置」）。
   *
   * 从这里开始**什么都不会落盘**：令牌、选中的片段都只活在 `panel` 里，
   * 直到点「保存」。以前「测试连接」会顺手把令牌写进配置，于是不点保存
   * 直接刷新页面，改动照样生效了。
   *
   * 进来就**自动验一次**：既省掉一次点击，也顺手把片段列表拉出来——
   * 「换一条云端」现在就走这条路（不再有单独的「切换目标 Gists」）。
   */
  function startEditing(): void {
    const token = syncConfigStore.value.token;
    panel = beginEditing(token);
    if (token.trim().length > 0) testConnection();
  }

  /** 取消：草稿整个丢掉（列表、选中项、自检结果都长在草稿上）。 */
  function cancelEditing(): void {
    panel = IDLE_DRAFT;
  }

  /**
   * 清空配置：令牌、Gist、同步记账全清掉（`localStorage` 的键也一并删），
   * 并把总开关关掉。
   *
   * 顺序要紧：`clearSyncState()` 要读配置里的 key 来清记账，配置先删就没得清了。
   */
  function clearConfig(): void {
    syncEngine.clearSyncState("云同步配置已清空");
    syncConfigStore.clear();
    panel = IDLE_DRAFT;
    refreshLocalBytes();
    toastStore.show("已清空云同步配置", "Gitee 上存储的代码片段仍被保留");
  }

  /** 保存：把草稿里的令牌 + 选中的代码片段写进配置，然后退出编辑态。 */
  function save(): void {
    // 按钮只在验过之后才可点（`verifiedDraft` 就是那颗按钮的开关）
    if (panel.kind !== "verified") return;

    const selectedId = panel.pickedId === NEW_GIST ? "" : panel.pickedId;
    const picked = panel.gists.find((g) => g.id === selectedId);
    const changedGist = selectedId !== savedGistId;

    const nextUrl =
      picked?.htmlUrl ?? (changedGist ? "" : syncConfigStore.value.gistUrl);
    // 换了云端 = 换了基准，旧记账对新云端没有意义（留着会把整包判成冲突）
    if (changedGist) {
      syncConfigStore.update({
        token: panel.text,
        enabled: true,
      });
      syncEngine.selectGist(selectedId, nextUrl);
    } else {
      syncConfigStore.update({
        token: panel.text,
        enabled: true,
        gistId: selectedId,
        gistUrl: nextUrl,
      });
    }

    // 自检结果只属于编辑态：带着它退出，常规态那颗按钮会一直亮着绿勾
    panel = IDLE_DRAFT;
    toastStore.show(
      "云同步已保存",
      selectedId ? "正在同步…" : "正在新建云端片段…",
    );
    // 立刻同步一次：选了已有的是「马上把云端拉下来」，选新建的是「马上把 Gist
    // 建出来并回填 id」。否则面板会一直停在「第一次同步时新建」，
    // 用户也不知道到底有没有生效。
    syncNow();
  }

  // ── 动作 ────────────────────────────────────────────────────────────────

  async function withBusy<T>(
    kind: typeof busy,
    task: () => Promise<T>,
  ): Promise<void> {
    busy = kind;
    try {
      await task();
      if (!destroyed) refreshLocalBytes();
    } finally {
      if (!destroyed) busy = "";
    }
  }

  /**
   * 测试连接：常规态验的是已存的配置，编辑态验的是草稿（成功与否都**不落盘**）。
   *
   * 反馈只有两处：**按钮自己变色**（成了绿、错了红）+ **失败时一条全局提示**。
   * 成功不弹提示——按钮变绿、列表出来，本身就是回执。
   */
  function testConnection(): void {
    // 已经在验了（按钮是灰的，但输入框里的回车绕得过去）
    if (isTesting(panel)) return;

    if (panel.kind === "idle") {
      panel = beginProbe(panel);
      void (async () => {
        const result = await syncEngine.testConnection();
        // 期间组件已卸载或进了编辑态：这次结果作废
        if (destroyed || panel.kind !== "idle" || panel.probe !== "testing") {
          return;
        }
        panel = settleProbe(panel, result.ok);
        refreshLocalBytes();
        if (result.ok) {
          // 展示页只要「亮一下」：两秒后回到原样（编辑态才一直留着绿勾）
          flashVerified();
        } else {
          toastStore.show("测试连接失败", result.message, "destructive");
        }
      })();
      return;
    }

    const attempted = panel.text.trim();
    if (attempted.length === 0) return; // 空令牌连请求都不用发
    panel = beginTest(panel);
    void verify(attempted);
  }

  /**
   * 编辑态验一份草稿：先验令牌，再**把账号里的代码片段列出来**让用户挑。
   *
   * 列表是这一步的关键——新设备没有本地记的 Gist ID，不列出来就只能闷头新建
   * 一条，于是「同一个令牌在别处同步」永远拿不到已有数据。
   *
   * `attempted` 是这次请求用的令牌：回来时如果草稿已经变了（用户改了字、退出
   * 了编辑态），这份结果整份作废——否则「进编辑态自动验一次」的响应会追着
   * 用户刚改的令牌，把列表又摆回来。
   */
  async function verify(attempted: string): Promise<void> {
    const stale = (): boolean =>
      destroyed || panel.kind !== "testing" || panel.text.trim() !== attempted;

    try {
      const result = await syncEngine.testConnection(attempted);
      if (stale()) return;
      if (!result.ok) {
        panel = failTest(panel, result.message);
        toastStore.show("测试连接失败", result.message, "destructive");
        return;
      }

      const list = await syncEngine.listGists(attempted);
      if (stale()) return;
      panel = settleTest(panel, list, savedGistId);
    } catch (error) {
      if (stale()) return;
      const reason = formatErrorMessage(error);
      panel = failTest(panel, reason);
      toastStore.show("测试连接失败", reason, "destructive");
    } finally {
      if (!destroyed) refreshLocalBytes();
    }
  }

  /**
   * 删掉云端某条代码片段（列表里那个垃圾桶，点两下才走到这里）。
   *
   * 删掉的正好是当前正在同步的那条时，顺手断开连接：本地记的 id 与记账
   * 对一条已经不存在的 Gist 没有任何意义，留着只会一直报「Gist 不见了」。
   */
  function removeGist(gistId: string): void {
    // 垃圾桶只长在列表上，而列表只在「验过」这一支里
    if (panel.kind !== "verified") return;
    const token = panel.text;

    void withBusy("delete", async () => {
      try {
        await syncEngine.deleteGist(gistId, token);
      } catch (error) {
        toastStore.show("删除失败", formatErrorMessage(error), "destructive");
        return;
      }

      panel = dropGist(panel, gistId);

      if (savedGistId === gistId) {
        syncEngine.forgetGist();
        toastStore.show("当前目标已删除", "连接已断开", "destructive");
        return;
      }
      toastStore.show("已删除", gistId, "success");
    });
  }

  function syncNow(): void {
    void withBusy("merge", async () => {
      const outcome = await syncEngine.sync();
      if (outcome.conflicts.length > 0) {
        // 冲突时给出明确指引：弹窗（以及上面面板）里会出现「保留本地 / 保留云端」
        toastStore.show(
          "存在题库冲突",
          `${outcome.conflicts.length} 个题库冲突`,
          "destructive",
        );
        return;
      }
      // 「云端有更新、但你正在做这个题库」：弹窗已经问了，不再叠一条 toast
      if (outcome.awaiting.length > 0) return;
      // 失败时引擎已切换为 error / offline 并发出错误提示，不再弹成功 Toast
      if (
        syncEngine.status.phase === "error" ||
        syncEngine.status.phase === "offline"
      ) {
        return;
      }
      toastStore.show("同步完成", describeSyncResult(outcome), "success");
    });
  }

  function reviewAwaiting(): void {
    void withBusy("merge", async () => {
      await syncEngine.reopenPendingPrompt();
    });
  }

  function forceUpload(): void {
    void withBusy("push", async () => {
      const outcome = await syncEngine.pushLocal();
      if (
        syncEngine.status.phase === "error" ||
        syncEngine.status.phase === "offline"
      ) {
        return;
      }
      toastStore.show(
        "已用本地覆盖云端",
        describeSyncResult(outcome),
        "success",
      );
    });
  }

  function forceDownload(): void {
    void withBusy("pull", async () => {
      // 下载成功后不整页刷新：落盘会广播，持有内存副本的地方各自重读
      await syncEngine.pullRemote();
    });
  }

  function setAutoSync(next: boolean): void {
    syncConfigStore.update({ autoSync: next });
    playSettingToggle(next);
  }

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  }
</script>

{#if guideDrawerLoader.current}
  {@const GuideDrawer = guideDrawerLoader.current}
  <GuideDrawer bind:open={guideOpen} />
{/if}

<section class="flex flex-col gap-3">
  <!-- ── 标题行：标签 + 说明 + 开关 ─────────────────────────────────── -->
  <div class="flex items-center justify-between gap-3">
    <div class="flex min-w-0 items-center">
      <Label
        for="sync-enabled"
        class="flex shrink-0 items-center gap-2 text-sm font-bold"
      >
        {#if enabled && !statusOk}
          <IconCloudOff size={15} stroke={2} class="text-destructive" />
        {:else if enabled}
          <IconCloud size={15} stroke={2} />
        {:else}
          <IconCloudOff size={15} stroke={2} />
        {/if}
        云同步
      </Label>
      <Button
        variant="ghost"
        size="icon"
        class="rounded-full"
        title="云同步说明"
        aria-label="云同步说明"
        onclick={() => (guideOpen = true)}
      >
        <IconHelp size={14} stroke={1.5} />
      </Button>
    </div>

    <div class="flex shrink-0 items-center gap-1.5">
      <Switch
        id="sync-enabled"
        checked={enabled}
        onCheckedChange={(checked) => setEnabled(checked)}
        size="sm"
      />
    </div>
  </div>

  {#if enabled}
    <div
      class="flex flex-col gap-3"
      transition:slide={{
        duration: prefersReducedMotion ? 0 : 220,
        easing: EASE_OUT,
      }}
    >
      {#if syncEngine.storageBlocked}
        <p
          transition:slide={{
            duration: prefersReducedMotion ? 0 : 180,
            easing: EASE_OUT,
          }}
          class="rounded-lg border border-destructive/40 bg-destructive/5 p-2.5 text-[11px] text-destructive"
        >
          本地存储<strong>不可写</strong>（隐私模式？），进度无法保存
        </p>
      {/if}
      {#if editing}
        <!-- ── 编辑态 ─────────────────────────────────────────── -->
        <SyncEditForm
          {panel}
          {firstTime}
          {anyBusy}
          {savedGistId}
          {remoteBankCount}
          onEditText={(next) => (panel = editText(next))}
          onPickGist={(gistId) => (panel = pickGist(panel, gistId))}
          onTestConnection={() => testConnection()}
          onRemoveGist={(gistId) => removeGist(gistId)}
          onSave={() => save()}
          onCancel={() => cancelEditing()}
          onClearConfig={() => clearConfig()}
        />
      {:else}
        <!--
                    ── 常规态：上面「信息展示」，下面「操作」────────────────
                    底下原来还有一行状态小字（「题库没有改动 · 09/15 10:41」+ 数据量），
                    已经并进上面那张卡片：需要知道的都在这儿，别处不再重复。
                -->
        <div class="flex flex-col gap-2" data-slot="sync-overview">
          <p class="text-xs font-medium text-muted-foreground">目标仓库</p>

          {#snippet syncCardStats()}
            <span
              data-slot="sync-card-stats"
              class="text-[11px] text-muted-foreground tabular-nums"
            >
              <!-- 整句写在一行里：中间换行会让 textContent 里多出空白 -->
              {#if syncEngine.targetMissing}
                {formatBytes(localBytes)} · 本地 {localBankCount}
                个题库
              {:else if localBankCount === remoteBankCount}
                {formatBytes(localBytes)} · {localBankCount} 个题库
              {:else}
                {formatBytes(localBytes)} · 本地 {localBankCount}
                个题库 · 云端 {remoteBankCount} 个题库
              {/if}
            </span>
          {/snippet}

          <div class="flex items-center gap-3">
            {#if savedGistId}
              <!-- 每条云端片段一张 identicon（seed 用 id） -->
              <Identicon seed={savedGistId} size={CARD_ICON_SIZE} />
            {:else}
              <span
                class="flex size-10 shrink-0 items-center justify-center rounded-full border border-dashed border-input text-muted-foreground"
                aria-hidden="true"
              >
                <IconDatabasePlus size={18} stroke={1.5} />
              </span>
            {/if}

            <div class="flex min-w-0 flex-col gap-0.5">
              {#if savedGistId}
                <span
                  data-slot="sync-card-note"
                  title={cardNoteTitle}
                  class="text-xs/snug font-medium text-foreground"
                >
                  {cardNote}
                </span>
                {@render syncCardStats()}
                <Button
                  variant="link"
                  class={cn(
                    "group h-auto w-fit max-w-full justify-start gap-0.5 truncate p-0 font-display-accent text-[10px] tracking-[0.06em] text-muted-foreground/60 uppercase underline-offset-2 hover:text-muted-foreground hover:underline",
                    syncEngine.targetMissing && "no-underline!",
                  )}
                  href={syncEngine.targetMissing
                    ? null
                    : syncConfigStore.value.gistUrl ||
                      "https://gitee.com/dashboard/gists"}
                  target="_blank"
                  rel="noreferrer"
                  title="在 Gitee 中打开"
                >
                  <span
                    class={cn(
                      "truncate",
                      syncEngine.targetMissing && "line-through",
                    )}
                  >
                    {savedGistId}
                  </span>
                  {#if syncEngine.targetMissing}
                    <span
                      class="shrink-0 font-sans text-[10px] tracking-normal text-destructive normal-case"
                    >
                      （已被删除）
                    </span>
                  {:else}
                    <IconArrowUpRight
                      size={12}
                      class="hidden size-3 shrink-0 group-hover:inline-block"
                    />
                  {/if}
                </Button>
              {:else}
                <span class="text-sm">第一次同步时新建</span>
                <span
                  data-slot="sync-card-note"
                  title={cardNoteTitle}
                  class="text-[11px] leading-relaxed text-muted-foreground"
                >
                  {cardNote}
                </span>
                {@render syncCardStats()}
              {/if}
            </div>
          </div>
        </div>

        <!-- 信息 / 操作 两段之间的细线 -->
        <div class="my-1 h-px bg-border/40" aria-hidden="true"></div>

        <!-- ── 操作：令牌（展示 / 测试 / 编辑）→ 立即同步 → 更多设置 ── -->
        <div class="flex items-center gap-2">
          <Input
            value={maskToken(syncConfigStore.value.token)}
            readonly
            tabindex={-1}
            aria-label="已保存的 Gitee 令牌（已打码）"
            class="min-w-0 flex-1 cursor-default font-mono text-[11px]"
          />
          <Button
            variant={savedState(panel) === "error" ? "destructive" : "outline"}
            data-state={justVerified ? "verified" : savedState(panel)}
            size="icon"
            class="shrink-0"
            title="测试连接"
            aria-label="测试连接"
            disabled={anyBusy}
            onclick={() => testConnection()}
          >
            {#if justVerified}
              <IconRosetteDiscountCheckFilled size={15} class="text-success" />
            {:else}
              <IconCloudCheck size={15} stroke={1.5} />
            {/if}
          </Button>
          <Button
            size="icon"
            class="shrink-0"
            title="修改配置"
            aria-label="修改配置"
            disabled={anyBusy}
            onclick={() => startEditing()}
          >
            <IconEdit size={15} stroke={1.5} />
          </Button>
        </div>

        <Button
          size="sm"
          class="w-full"
          disabled={anyBusy}
          onclick={() => syncNow()}
        >
          <IconCloudUp size={15} stroke={1.5} />
          {busy === "merge" ? "同步中…" : "立即同步"}
        </Button>

        <!-- ── 待确认：点击「稍后」后提供显式恢复入口 ────────────── -->
        {#if status.phase === "awaiting"}
          <div
            data-slot="sync-awaiting-bar"
            transition:slide={{
              duration: prefersReducedMotion ? 0 : 180,
              easing: EASE_OUT,
            }}
            class="flex items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/5 px-2.5 py-2"
          >
            <span class="text-xs font-medium">有云端更新待确认</span>
            <Button
              variant="outline"
              size="sm"
              disabled={anyBusy}
              onclick={() => reviewAwaiting()}
            >
              查看待确认更新
            </Button>
          </div>
        {/if}

        <!-- ── 冲突：同一个题库两边都改过，等用户拍板 ─────────────── -->
        {#if status.conflicts.length > 0}
          <div
            transition:slide={{
              duration: prefersReducedMotion ? 0 : 180,
              easing: EASE_OUT,
            }}
          >
            <SyncConflictPanel conflicts={status.conflicts} />
          </div>
        {/if}

        <SyncMoreSettings
          bind:open={detailsOpen}
          {autoSync}
          {anyBusy}
          {preSyncBackup}
          {now}
          onAutoSyncChange={(checked) => setAutoSync(checked)}
          onRestorePreSyncBackup={handleRestorePreSyncBackup}
          onForceUpload={() => forceUpload()}
          onForceDownload={() => forceDownload()}
        />
      {/if}
    </div>
  {:else if preSyncBackup}
    <!-- 云同步关闭时若仍留有上次同步前备份，单独露出恢复入口 -->
    <div
      transition:slide={{
        duration: prefersReducedMotion ? 0 : 200,
        easing: EASE_OUT,
      }}
    >
      <SyncPreSyncBackupRow
        backup={preSyncBackup}
        {now}
        disabled={anyBusy}
        onRestore={handleRestorePreSyncBackup}
      />
    </div>
  {/if}
</section>
