<script lang="ts">
  import { slide } from "svelte/transition";
  import { EASE_OUT } from "@/config/motion";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import ConfirmActionButton from "$lib/components/ConfirmActionButton.svelte";
  import ScrollFade from "@/components/shared/ScrollFade.svelte";
  import Identicon from "../Identicon.svelte";
  import { cn, prefersReducedMotion } from "$lib/utils";
  import { formatAbsoluteTime } from "$lib/time";
  import IconCloudCheck from "@tabler/icons-svelte/icons/cloud-check";
  import IconTrashX from "@tabler/icons-svelte/icons/trash-x";
  import IconDatabasePlus from "@tabler/icons-svelte/icons/database-plus";
  import IconEye from "@tabler/icons-svelte/icons/eye";
  import IconEyeOff from "@tabler/icons-svelte/icons/eye-off";
  import IconCheck from "@tabler/icons-svelte/icons/check";
  import IconRosetteDiscountCheckFilled from "@tabler/icons-svelte/icons/rosette-discount-check-filled";
  import { playSettingChoice } from "@/sound";
  import { looksLikeSyncGist } from "@/features/sync/types";
  import {
    NEW_GIST,
    draftState,
    draftText,
    type TokenDraft,
  } from "@/features/sync/draft";

  /**
   * 代码片段列表每行行首的图标边长（px）。
   *
   * 就是个死数：identicon 和「新建」的数据库图标取同一个值，两种行的文字
   * 左边缘才对得齐。
   */
  const ICON_SIZE = 30;

  interface Props {
    panel: TokenDraft;
    firstTime: boolean;
    anyBusy: boolean;
    savedGistId: string;
    remoteBankCount: number;
    onEditText: (next: string) => void;
    onPickGist: (gistId: string) => void;
    onTestConnection: () => void;
    onRemoveGist: (gistId: string) => void;
    onSave: () => void;
    onCancel: () => void;
    onClearConfig: () => void;
  }

  let {
    panel,
    firstTime,
    anyBusy,
    savedGistId,
    remoteBankCount,
    onEditText,
    onPickGist,
    onTestConnection,
    onRemoveGist,
    onSave,
    onCancel,
    onClearConfig,
  }: Props = $props();

  let keyVisible = $state(false);

  const tokenText = $derived(draftText(panel));
  const draftValid = $derived(tokenText.trim().length > 0);
  const verifiedDraft = $derived(panel.kind === "verified" ? panel : null);
  const syncGists = $derived(
    (verifiedDraft?.gists ?? []).filter((g) => looksLikeSyncGist(g)),
  );

  function formatTime(at: number): string {
    return at ? formatAbsoluteTime(at) : "从未";
  }
</script>

{#snippet gistOption(value: string, primary: string, secondary: string)}
  <!--
    行是 div、里面才是 label：垃圾桶必须待在 label **外面**。
    在 label 里点任何东西都可能顺带选中这一行（HTML 的 label 激活规则在
    各实现里并不一致），删一条片段不该顺手改「同步到哪条」。
  -->
  <div
    data-slot="gist-option"
    data-value={value}
    data-selected={verifiedDraft?.pickedId === value ? "true" : "false"}
    class={cn(
      "flex items-center gap-2 px-2.5 py-2 transition-colors",
      verifiedDraft?.pickedId === value
        ? "bg-accent"
        : "focus-within:bg-accent/60 hover:bg-accent/60",
    )}
  >
    <label class="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
      <input
        type="radio"
        name="sync-gist"
        class="sr-only"
        {value}
        checked={verifiedDraft?.pickedId === value}
        onchange={() => {
          onPickGist(value);
          playSettingChoice();
        }}
      />
      {#if value === NEW_GIST}
        <!-- 还没建出来的那条：一眼看出是「新建」，不假装成一条已有片段 -->
        <IconDatabasePlus
          size={ICON_SIZE}
          stroke={1.5}
          class="shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
      {:else}
        <!-- 每条代码片段一张 identicon：seed 用 id，换条目就换一张脸 -->
        <Identicon seed={value} size={ICON_SIZE} />
      {/if}
      <!-- 已有片段把「更新时间 / 题库数」放主行，ID 弱化为次要装饰编号；「新建」保持标题在上 -->
      <span class="flex min-w-0 flex-1 flex-col gap-0.5">
        {#if value === NEW_GIST}
          <span class="truncate text-xs font-medium" data-slot="gist-option-id">
            {primary}
          </span>
          <span
            class="truncate text-[11px] text-muted-foreground"
            data-slot="gist-option-meta"
          >
            {secondary}
          </span>
        {:else}
          <span
            class="truncate text-xs font-medium text-foreground"
            data-slot="gist-option-meta"
          >
            {secondary}
          </span>
          <span
            class="truncate font-display-accent text-[10px] tracking-[0.06em] text-muted-foreground/60 uppercase"
            data-slot="gist-option-id"
          >
            {primary}
          </span>
        {/if}
      </span>
    </label>
    {#if verifiedDraft?.pickedId === value}
      <IconCheck size={14} stroke={2} class="shrink-0" />
    {/if}
    {#if value !== NEW_GIST}
      <!--
        「新建」那一行没有东西可删，所以垃圾桶只出现在真片段上。
        点两下才真删（`ConfirmActionButton`）：第一下只是变成红圈确认态。
      -->
      <span class="flex shrink-0 items-center" data-slot="gist-delete">
        <ConfirmActionButton
          unstyled
          class="flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-destructive"
          confirmClass="text-destructive ring-destructive/40 ring-2"
          idleTitle="删除此云端片段"
          confirmTitle="再次点击以删除（不可恢复）"
          aria-label={`删除代码片段 ${value}`}
          disabled={anyBusy}
          onConfirm={() => onRemoveGist(value)}
        >
          {#snippet children()}
            <IconTrashX size={14} stroke={1.5} />
          {/snippet}
        </ConfirmActionButton>
      </span>
    {/if}
  </div>
{/snippet}

<div class="flex gap-2">
  <Input
    value={tokenText}
    type={keyVisible ? "text" : "password"}
    placeholder="Gitee 私人令牌"
    aria-label="Gitee 私人令牌"
    class="font-mono text-[11px]"
    oninput={(event) => {
      // 令牌一变，之前那次自检就不算数了：列表收起来、保存变灰
      onEditText(event.currentTarget.value);
    }}
    onkeydown={(event) => {
      if (event.key === "Enter" && !event.isComposing && draftValid) {
        onTestConnection();
      }
    }}
  />
  <Button
    variant="outline"
    size="icon"
    class="shrink-0"
    title={keyVisible ? "隐藏" : "显示"}
    aria-label={keyVisible ? "隐藏令牌" : "显示令牌"}
    onclick={() => (keyVisible = !keyVisible)}
  >
    {#if keyVisible}
      <IconEyeOff size={15} stroke={1.5} />
    {:else}
      <IconEye size={15} stroke={1.5} />
    {/if}
  </Button>
</div>

<p class="text-[11px] leading-relaxed text-muted-foreground">
  <a
    class="underline underline-offset-2"
    href="https://gitee.com/profile/personal_access_tokens"
    target="_blank"
    rel="noreferrer"
  >
    Gitee → 设置 → 私人令牌
  </a>，权限仅需 <code>gists</code>。令牌仅存储于本机，不会上传。
</p>

<!-- 反馈只有按钮自己：验过变绿、错了变红（具体原因走全局提示） -->
<Button
  variant={panel.kind === "failed" ? "destructive" : "outline"}
  data-state={draftState(panel)}
  size="sm"
  class="w-full"
  disabled={!draftValid || anyBusy}
  onclick={onTestConnection}
>
  <IconCloudCheck size={15} stroke={1.5} />
  {panel.kind === "testing" ? "测试中…" : "测试连接"}
  {#if panel.kind === "verified"}
    <IconRosetteDiscountCheckFilled class="text-success" />
  {/if}
</Button>

<!-- ── 选一条代码片段 ─────────────────────────────── -->
{#if verifiedDraft}
  <div
    class="flex flex-col gap-2"
    transition:slide={{
      duration: prefersReducedMotion ? 0 : 200,
      easing: EASE_OUT,
    }}
  >
    <p class="text-xs font-medium">选择代码片段</p>

    <!--
      这里原来挂的是 shadcn 的 Select。它在这个面板里注定难用：
      弹层要在 Dialog（z-(--z-dialog)、overflow-hidden）里开，既要压 z-index、
      又会被祖先的 overflow 裁；条目还是单行 nowrap，长长一条 id
      就把弹层撑得比面板还宽，触发器里的字也被硬切掉。
      干脆摊成一份常驻的单选列表，每条两行：一行说「选哪条」，
      一行放时间与 id。没有浮层，也就没有层级和裁剪的问题。
    -->
    <ScrollFade
      fadeSize={16}
      class="max-h-56 rounded-lg border border-input"
      contentClass="divide-border/60 divide-y"
      viewportProps={{
        role: "radiogroup",
        "aria-label": "选择代码片段",
      }}
    >
      {@render gistOption(NEW_GIST, "新建", "新建代码片段")}
      {#each syncGists as gist (gist.id)}
        <!--
          每条只报「id + 更新时间」。云端题库数只有**当前用的
          那条**是现成的（上次自检 / 同步数出来的）；别的条目
          要数就得逐条拉内容，打开一次列表就是十几个请求，
          不值当——所以不报。
        -->
        {@render gistOption(
          gist.id,
          gist.id,
          gist.id === savedGistId
            ? `更新于 ${formatTime(gist.updatedAt)} · 云端 ${remoteBankCount} 个题库`
            : `更新于 ${formatTime(gist.updatedAt)}`,
        )}
      {/each}
    </ScrollFade>
  </div>
{/if}

<div class="flex items-center gap-2">
  <!--
    保存是**唯一**落盘的地方：上面填的令牌、选的片段都只是草稿，
    取消或直接刷新页面都不会生效（以前「测试连接」会顺手写进去）。

    能点它的前提是「这次测试连接过了」（`verifiedDraft` 非空）：
      - 第一次配置：没验过连按钮都不出现（列表也还没出来，没什么可保存的）；
      - 再次编辑：按钮一直在，但验过之前是灰的；改了令牌立刻又变灰。
  -->
  {#if !firstTime || verifiedDraft}
    <Button
      size="sm"
      class="flex-1"
      disabled={!verifiedDraft || anyBusy}
      onclick={onSave}
    >
      <IconCheck size={15} stroke={1.5} />
      保存
    </Button>
  {/if}
  {#if !firstTime}
    <Button variant="ghost" size="sm" disabled={anyBusy} onclick={onCancel}>
      取消
    </Button>
  {/if}

  {#if !firstTime}
    <ConfirmActionButton
      variant="ghost"
      size="sm"
      class="text-destructive hover:text-destructive"
      idleLabel="清空配置"
      confirmLabel="确认清空"
      idleTitle="清空本地同步配置"
      confirmTitle="确认清空？本地题库与进度不受影响"
      disabled={anyBusy}
      onConfirm={onClearConfig}
    />
  {/if}
</div>
