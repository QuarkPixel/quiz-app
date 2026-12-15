<script lang="ts">
    import {
        APP_SHORTCUTS,
        SOUND_VOLUME_MAX,
        SOUND_VOLUME_MIN,
        SOUND_VOLUME_STEP,
    } from "@/config";
    import { modKeyLabel } from "$lib/platform";
    import { tick, untrack } from "svelte";
    import * as Dialog from "$lib/components/ui/dialog";
    import { Button } from "$lib/components/ui/button";
    import { Switch } from "$lib/components/ui/switch";
    import { Label } from "$lib/components/ui/label";
    import * as Slider from "$lib/components/ui/slider";
    import * as ToggleGroup from "$lib/components/ui/toggle-group";
    import logoRaw from "/assets/icons/logo.svg?raw";
    import iconMonoRaw from "/assets/icons/icon-mono.svg?raw";

    import { Separator } from "$lib/components/ui/separator";
    import { Kbd, KbdGroup } from "$lib/components/ui/kbd";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import { prefersReducedMotion } from "$lib/utils";
    import { formatAbsoluteTime } from "$lib/time";
    import { slide } from "svelte/transition";
    import { EASE_OUT } from "@/config/motion";
    import SyncSettings from "./SyncSettings.svelte";
    import IconInfoCircle from "@tabler/icons-svelte/icons/info-circle";
    import IconDownload from "@tabler/icons-svelte/icons/download";
    import IconUpload from "@tabler/icons-svelte/icons/upload";
    import IconTrashX from "@tabler/icons-svelte/icons/trash-x";
    import IconBrandGithub from "@tabler/icons-svelte/icons/brand-github";
    import IconExternalLink from "@tabler/icons-svelte/icons/external-link";
    import ConfirmActionButton from "$lib/components/ConfirmActionButton.svelte";
    import { syncEngine } from "@/features/sync/engine.svelte";
    import { syncConfigStore } from "@/features/sync/config.svelte";
    import { toastStore } from "@/features/toast.svelte";
    import { globalSettingsStore } from "@/features/globalSettings.svelte";
    import { globalSettingsDialog } from "@/features/globalSettingsDialog.svelte";
    import { downloadTextFile } from "@/features/bankFiles";
    import ScrollFade from "@/components/shared/ScrollFade.svelte";
    import {
        clearAllLocalStorage,
        createLocalBackup,
        parseLocalBackup,
        restoreLocalBackup,
        type LocalBackupData,
    } from "@/features/sync/localBackup";
    import {
        applySoundEnabledPreference,
        setSoundVolumePreference,
        toggleAutoNextPreference,
    } from "@/features/globalSettingsActions";
    import {
        appSound,
        attachOverlaySound,
        playSettingChoice,
        playSettingToggle,
    } from "@/sound";
    import type { FontFamily } from "@/types";

    interface Props {
        open?: boolean;
    }

    let { open = $bindable(false) }: Props = $props();

    // 这个 dialog 挂在侧边栏，不依赖具体题库的 QuizSession，所以直接读写共享 store。
    const settings = globalSettingsStore;

    // 浮层的开合由状态驱动（图标 / ⌘⇧I / 任何 show() 都走同一条）。
    attachOverlaySound(() => open);

    function showToast(
        title: string,
        description?: string,
        variant?: "default" | "success" | "destructive",
    ): void {
        toastStore.show(title, description, variant);
    }

    function setSoundEnabled(next: boolean): void {
        applySoundEnabledPreference(settings, next, showToast, appSound);
    }

    function setSoundVolume(next: number): void {
        setSoundVolumePreference(settings, next, appSound);
    }

    function toggleAutoNext(): void {
        toggleAutoNextPreference(settings, showToast, appSound);
    }

    function setAutoSubmitOnSelection(next: boolean): void {
        settings.update({ autoSubmitOnSelection: next });
        playSettingToggle(next);
    }

    // 字体必须恒有一个选中项：bits-ui 单选点击已选项会收到空串，强制回退拒绝取消。
    let selectedFont = $state<FontFamily>(
        untrack(() => settings.value.fontFamily),
    );
    $effect(() => {
        selectedFont = settings.value.fontFamily;
    });

    function setFontFamily(value: string): void {
        if (value !== "sans" && value !== "serif") {
            selectedFont = settings.value.fontFamily;
            return;
        }
        if (value === settings.value.fontFamily) return;
        settings.update({ fontFamily: value });
        playSettingChoice();
    }

    // ── 空状态「配置云同步」跳转定位 ──────────────────────────────────────
    let syncSectionEl = $state<HTMLDivElement | null>(null);
    let lastFocusSyncSeq = 0;
    $effect(() => {
        const seq = globalSettingsDialog.focusSyncSeq;
        if (!open || seq === 0 || seq === lastFocusSyncSeq) return;
        lastFocusSyncSeq = seq;
        void tick().then(() => {
            syncSectionEl?.scrollIntoView({
                behavior: prefersReducedMotion ? "auto" : "smooth",
                block: "start",
            });
        });
    });

    // ── 本地完整备份 / 恢复 ───────────────────────────────────────────────
    let backupFileInput = $state<HTMLInputElement | null>(null);
    let pendingBackup = $state<{
        fileName: string;
        data: LocalBackupData;
        bankCount: number;
    } | null>(null);

    function handleExportBackup(): void {
        try {
            const { filename, content, bankCount } = createLocalBackup();
            downloadTextFile(filename, content);
            appSound.play("bank-exported");
            showToast(
                "完整备份已导出",
                `包含 ${bankCount} 个题库与全局设置。`,
                "success",
            );
        } catch (e) {
            showToast(
                "导出备份失败",
                e instanceof Error ? e.message : "未知错误",
                "destructive",
            );
        }
    }

    function openBackupFilePicker(): void {
        if (!backupFileInput) return;
        backupFileInput.value = "";
        backupFileInput.click();
    }

    async function onBackupFileChosen(): Promise<void> {
        const file = backupFileInput?.files?.[0];
        if (!file) return;
        try {
            const text = await file.text();
            const parsed = parseLocalBackup(text);
            if (!parsed.ok) {
                showToast("备份文件无效", parsed.error, "destructive");
                return;
            }
            pendingBackup = {
                fileName: file.name,
                data: parsed.data,
                bankCount: parsed.bankCount,
            };
        } catch (e) {
            showToast(
                "读取备份失败",
                e instanceof Error ? e.message : "未知错误",
                "destructive",
            );
        }
    }

    function applyPendingBackup(strategy: "merge" | "overwrite"): void {
        if (!pendingBackup) return;
        const { data } = pendingBackup;
        pendingBackup = null;
        try {
            const summary = restoreLocalBackup(data, strategy);
            appSound.play("data-imported");
            const desc =
                strategy === "merge"
                    ? `新增 ${summary.addedBanks} 个题库，合并 ${summary.mergedBanks} 个题库进度。`
                    : `已恢复 ${summary.totalBanks} 个题库与全局设置。`;
            showToast("备份恢复完成", desc, "success");
        } catch (e) {
            showToast(
                "恢复备份失败",
                e instanceof Error ? e.message : "未知错误",
                "destructive",
            );
        }
    }

    // ── 清空本地缓存 ──────────────────────────────────────────────────────
    let clearCacheButton: ConfirmActionButton;
    $effect(() => {
        if (!open) clearCacheButton?.reset();
    });

    function handleClearLocalCache(): void {
        syncEngine.clearSyncState("本地缓存已清空");
        syncConfigStore.clear();
        clearAllLocalStorage();
        settings.reload();
        open = false;
        window.location.assign("/");
    }
</script>

<Dialog.Root bind:open>
    <Dialog.Content
        mobileFullscreen
        class="bg-card flex flex-col gap-0 overflow-hidden p-0 sm:max-h-[calc(100vh-4rem)] sm:w-[calc(100vw-2rem)] sm:max-w-md sm:p-0"
    >
        <Dialog.Header class="border-b px-5 py-3.5">
            <Dialog.Title class="text-base font-semibold">
                全局设置
            </Dialog.Title>
        </Dialog.Header>

        <ScrollFade
            class="min-h-0 flex-1"
            viewportClass="px-5 py-4"
            contentClass="flex flex-col gap-4"
        >
            <section class="flex flex-col gap-2.5">
                <div class="flex items-center justify-between gap-3">
                    <Label
                        for="global-sound-enabled"
                        class="flex items-center gap-2 text-sm font-normal"
                    >
                        音效
                        <KbdGroup class="text-[10px]">
                            <Kbd>{modKeyLabel}</Kbd>
                            <Kbd>{APP_SHORTCUTS.toggleSound.kbd}</Kbd>
                        </KbdGroup>
                    </Label>
                    <Switch
                        id="global-sound-enabled"
                        checked={settings.value.soundEnabled}
                        onCheckedChange={(checked) => setSoundEnabled(checked)}
                        size="sm"
                    />
                </div>

                <!--
                    音量是音效的附属项：关掉音效时整行不出现，开关与下一项之间
                    仍走 section 的统一 gap；打开时才用 mb-1.5 把「音效 + 音量」
                    这一组和下一项隔开，看上去像这一项长出来的子选项。
                -->
                {#if settings.value.soundEnabled}
                    <div
                        class="mb-1.5 flex items-center justify-between gap-3"
                        transition:slide={{
                            duration: prefersReducedMotion ? 0 : 180,
                            easing: EASE_OUT,
                        }}
                    >
                        <Label
                            for="global-sound-volume"
                            class="text-muted-foreground text-xs font-normal"
                        >
                            音量
                        </Label>
                        <div class="flex items-center gap-2">
                            <Slider.Root
                                type="single"
                                min={SOUND_VOLUME_MIN}
                                max={SOUND_VOLUME_MAX}
                                step={SOUND_VOLUME_STEP}
                                value={settings.value.soundVolume}
                                onValueChange={(value) => setSoundVolume(value)}
                                class="w-28 sm:w-32"
                            >
                                {#snippet children({ thumbs })}
                                    <span
                                        data-orientation="horizontal"
                                        class="bg-muted relative grow overflow-hidden rounded-full data-[orientation=horizontal]:h-1.5 data-[orientation=horizontal]:w-full"
                                    >
                                        <Slider.Range />
                                    </span>
                                    {#each thumbs as thumb (thumb)}
                                        <Slider.Thumb
                                            id="global-sound-volume"
                                            index={thumb}
                                            aria-label="音效音量"
                                        />
                                    {/each}
                                {/snippet}
                            </Slider.Root>
                            <span
                                class="text-muted-foreground w-9 text-right text-xs tabular-nums"
                            >
                                {Math.round(settings.value.soundVolume * 100)}%
                            </span>
                        </div>
                    </div>
                {/if}

                <div class="flex items-center justify-between gap-3">
                    <Label
                        for="global-auto-submit"
                        class="text-sm font-normal flex items-center gap-1"
                    >
                        选中答案自动提交
                        <Tooltip.Root>
                            <Tooltip.Trigger>
                                {#snippet child({ props })}
                                    <button
                                        {...props}
                                        type="button"
                                        class="text-muted-foreground hover:text-foreground inline-flex items-center justify-center"
                                        aria-label="关于自动提交"
                                    >
                                        <IconInfoCircle
                                            size={14}
                                            stroke={1.5}
                                        />
                                    </button>
                                {/snippet}
                            </Tooltip.Trigger>
                            <Tooltip.Content side="top" align="center">
                                <span class="flex items-center">
                                    单选&thinsp;/&thinsp;判断&thinsp;题选中时，自动提交答案。
                                </span>
                            </Tooltip.Content>
                        </Tooltip.Root>
                    </Label>
                    <Switch
                        id="global-auto-submit"
                        checked={settings.value.autoSubmitOnSelection}
                        onCheckedChange={(checked) =>
                            setAutoSubmitOnSelection(checked)}
                        size="sm"
                    />
                </div>

                <div class="flex items-center justify-between gap-3">
                    <Label
                        for="global-auto-next"
                        class="flex items-center gap-2 text-sm font-normal"
                    >
                        答对自动下一题
                        <KbdGroup class="text-[10px]">
                            <Kbd>{modKeyLabel}</Kbd>
                            <Kbd>{APP_SHORTCUTS.toggleAutoNext.kbd}</Kbd>
                        </KbdGroup>
                    </Label>
                    <Switch
                        id="global-auto-next"
                        checked={settings.value.autoNextOnCorrect}
                        onCheckedChange={() => toggleAutoNext()}
                        size="sm"
                    />
                </div>

                <div class="flex items-center justify-between gap-3">
                    <span
                        id="global-font-family-label"
                        class="text-sm font-normal"
                    >
                        字体
                    </span>
                    <ToggleGroup.Root
                        id="global-font-family"
                        type="single"
                        aria-labelledby="global-font-family-label"
                        bind:value={selectedFont}
                        onValueChange={setFontFamily}
                        variant="outline"
                        size="sm"
                    >
                        <ToggleGroup.Item
                            value="sans"
                            aria-label="非衬线体"
                            class="h-7 px-2.5 font-sans text-xs"
                        >
                            非衬线
                        </ToggleGroup.Item>
                        <ToggleGroup.Item
                            value="serif"
                            aria-label="衬线体"
                            class="h-7 px-2.5 font-serif text-xs"
                        >
                            衬线
                        </ToggleGroup.Item>
                    </ToggleGroup.Root>
                </div>
            </section>

            <Separator />

            <div bind:this={syncSectionEl}>
                <SyncSettings />
            </div>

            <Separator />

            <section class="flex flex-col gap-2.5">
                <p class="text-muted-foreground text-xs font-medium">
                    本地数据
                </p>
                <div class="flex gap-2">
                    <Button
                        variant="outline"
                        size="sm"
                        class="flex-1 gap-1.5"
                        onclick={handleExportBackup}
                    >
                        <IconDownload size={14} stroke={1.75} />
                        导出完整备份
                    </Button>
                    <Button
                        variant="outline"
                        size="sm"
                        class="flex-1 gap-1.5"
                        onclick={openBackupFilePicker}
                    >
                        <IconUpload size={14} stroke={1.75} />
                        从备份恢复
                    </Button>
                </div>
                <ConfirmActionButton
                    bind:this={clearCacheButton}
                    variant="outline"
                    size="sm"
                    class="text-destructive hover:bg-destructive/10 hover:text-destructive w-full gap-1.5"
                    confirmClass="border-destructive bg-destructive text-destructive-foreground hover:bg-destructive/90 hover:text-destructive-foreground"
                    onConfirm={handleClearLocalCache}
                >
                    {#snippet children({ confirming })}
                        <IconTrashX size={14} stroke={1.75} />
                        {confirming
                            ? "再次点击以清空全部本地数据"
                            : "清空本地缓存"}
                    {/snippet}
                </ConfirmActionButton>
            </section>

            <Separator />

            <!-- 底部品牌落款与 GitHub 链接 -->
            <div
                class="flex flex-col items-center gap-2 pt-1.5 pb-2 select-none"
            >
                <div class="text-foreground/45 flex items-center gap-2.5">
                    <div
                        class="flex size-7 shrink-0 items-center justify-center [&_svg]:size-6.5"
                        aria-hidden="true"
                    >
                        {@html iconMonoRaw}
                    </div>
                    <div
                        class="[&_svg]:h-4.5 [&_svg]:w-auto"
                        role="img"
                        aria-label="Quiz! aPP."
                    >
                        {@html logoRaw}
                    </div>
                </div>
                <a
                    href="https://github.com/QuarkPixel/quiz-app"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="text-muted-foreground/80 hover:text-foreground inline-flex items-center gap-1.5 text-xs transition-colors"
                >
                    <IconBrandGithub size={13} stroke={1.75} aria-hidden="true" />
                    <span>QuarkPixel/quiz-app</span>
                    <IconExternalLink size={12} stroke={1.75} aria-hidden="true" />
                </a>
            </div>
        </ScrollFade>
    </Dialog.Content>
</Dialog.Root>

<input
    bind:this={backupFileInput}
    type="file"
    accept="application/json,.json"
    class="hidden"
    onchange={() => void onBackupFileChosen()}
/>

<Dialog.Root
    open={pendingBackup !== null}
    onOpenChange={(nextOpen) => {
        if (!nextOpen) pendingBackup = null;
    }}
>
    <Dialog.Content class="max-w-sm">
        <Dialog.Header>
            <Dialog.Title>从备份恢复</Dialog.Title>
            <Dialog.Description>
                {#if pendingBackup}
                    备份文件「{pendingBackup.fileName}」包含 {pendingBackup.bankCount} 个题库{#if pendingBackup.data.exportedAt > 0}（导出于 {formatAbsoluteTime(pendingBackup.data.exportedAt)}）{/if}。请选择恢复方式：
                {/if}
            </Dialog.Description>
        </Dialog.Header>
        <Dialog.Footer class="flex-col gap-2 sm:flex-row">
            <Button
                variant="outline"
                size="sm"
                onclick={() => (pendingBackup = null)}
            >
                取消
            </Button>
            <Button
                variant="destructive"
                size="sm"
                onclick={() => applyPendingBackup("overwrite")}
            >
                覆盖本地
            </Button>
            <Button
                size="sm"
                onclick={() => applyPendingBackup("merge")}
            >
                智能合并
            </Button>
        </Dialog.Footer>
    </Dialog.Content>
</Dialog.Root>
