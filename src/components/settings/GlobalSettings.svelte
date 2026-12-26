<script lang="ts">
    import { SOUND_VOLUME_MAX, SOUND_VOLUME_MIN } from "@/config";

    /** 音量滑块调整步长（仅本设置面板消费）。 */
    const SOUND_VOLUME_STEP = 0.05;
    import { tick, untrack } from "svelte";
    import * as Dialog from "$lib/components/ui/dialog";
    import { Button } from "$lib/components/ui/button";
    import { Switch } from "$lib/components/ui/switch";
    import { Label } from "$lib/components/ui/label";
    import * as Slider from "$lib/components/ui/slider";
    import * as ToggleGroup from "$lib/components/ui/toggle-group";

    import { Separator } from "$lib/components/ui/separator";
    import { prefersReducedMotion } from "$lib/utils";
    import { formatAbsoluteTime, formatRelativeTime } from "$lib/time";
    import { slide } from "svelte/transition";
    import { EASE_OUT } from "@/config/motion";
    import SyncSettings from "./SyncSettings.svelte";
    import IconDownload from "@tabler/icons-svelte/icons/download";
    import IconUpload from "@tabler/icons-svelte/icons/upload";
    import IconHistory from "@tabler/icons-svelte/icons/history";
    import IconTrashX from "@tabler/icons-svelte/icons/trash-x";
    import ConfirmActionButton from "$lib/components/ConfirmActionButton.svelte";
    import AnimatedNumber from "$lib/components/AnimatedNumber.svelte";
    import { syncEngine } from "@/features/sync/engine.svelte";
    import { syncConfigStore } from "@/features/sync/config.svelte";
    import { toastStore } from "@/features/toast.svelte";
    import { applyFontFamily } from "@/globalSettings";
    import { globalSettingsStore } from "@/features/globalSettings.svelte";
    import { globalSettingsDialog } from "@/features/globalSettingsDialog.svelte";
    import { downloadTextFile } from "@/features/bankFiles";
    import { formatLocationUrl, HOME_ROUTE } from "@/features/routing/route";
    import {
        clearAllLocalStorage,
        createLocalBackup,
        getPreSyncBackupMeta,
        parseLocalBackup,
        restoreLocalBackup,
        restorePreSyncBackup,
        type LocalBackupData,
        type PreSyncBackupMeta,
    } from "@/features/sync/localBackup";
    import {
        applySoundEnabledPreference,
        setSoundVolumePreference,
    } from "@/features/globalSettingsActions";
    import {
        appSound,
        playSettingChoice,
    } from "@/sound";
    import type { FontFamily } from "@/types";

    interface Props {
        onClose?: () => void;
    }

    let { onClose }: Props = $props();

    // 这个面板由 Sidebar 的 LazyDialog 承载，不依赖具体题库的 QuizSession，直接读写共享 store。
    const settings = globalSettingsStore;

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
        applyFontFamily(value);
        playSettingChoice();
    }

    // ── 空状态「配置云同步」跳转定位 ──────────────────────────────────────
    let syncSectionEl = $state<HTMLDivElement | null>(null);
    $effect(() => {
        if (!globalSettingsDialog.focusSyncPending) return;
        globalSettingsDialog.consumeFocusSync();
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

    let preSyncBackup = $state<PreSyncBackupMeta | null>(getPreSyncBackupMeta());

    $effect(() => {
        preSyncBackup = getPreSyncBackupMeta();
        return syncEngine.subscribe(() => {
            preSyncBackup = getPreSyncBackupMeta();
        });
    });

    function applyPendingBackup(): void {
        if (!pendingBackup) return;
        const { data } = pendingBackup;
        pendingBackup = null;
        try {
            const summary = restoreLocalBackup(data);
            appSound.play("data-imported");
            showToast(
                "备份恢复完成",
                `已恢复 ${summary.totalBanks} 个题库与全局设置。`,
                "success",
            );
        } catch (e) {
            showToast(
                "恢复备份失败",
                e instanceof Error ? e.message : "未知错误",
                "destructive",
            );
        }
    }

    function handleRestorePreSyncBackup(): void {
        try {
            const summary = restorePreSyncBackup();
            if (!summary) {
                preSyncBackup = null;
                showToast("暂无可恢复的同步前备份", undefined, "destructive");
                return;
            }
            appSound.play("data-imported");
            showToast(
                "已恢复同步前备份",
                `已恢复 ${summary.totalBanks} 个题库与全局设置。`,
                "success",
            );
        } catch (e) {
            showToast(
                "恢复同步前备份失败",
                e instanceof Error ? e.message : "未知错误",
                "destructive",
            );
        }
    }

    // ── 清空本地缓存 ──────────────────────────────────────────────────────
    function handleClearLocalCache(): void {
        syncEngine.clearSyncState("本地缓存已清空");
        syncConfigStore.clear();
        clearAllLocalStorage();
        settings.reload();
        onClose?.();
        const base =
            typeof import.meta.env?.BASE_URL === "string" &&
            import.meta.env.BASE_URL.length > 0
                ? import.meta.env.BASE_URL
                : "/";
        window.location.assign(
            formatLocationUrl(window.location, HOME_ROUTE, base),
        );
    }
</script>

<section class="flex flex-col gap-2.5">
                <div class="flex items-center justify-between gap-3">
                    <Label
                        for="global-sound-enabled"
                        class="text-sm font-normal"
                    >
                        音效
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
                                class="font-display-accent text-foreground/70 w-9 text-right text-xs tracking-normal tabular-nums"
                            >
                                <AnimatedNumber
                                    value={Math.round(
                                        settings.value.soundVolume * 100,
                                    )}
                                />%
                            </span>
                        </div>
                    </div>
                {/if}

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
                {#if preSyncBackup}
                    {@const backup = preSyncBackup}
                    <ConfirmActionButton
                        variant="outline"
                        size="sm"
                        class="w-full gap-1.5"
                        title={formatAbsoluteTime(backup.savedAt)}
                        onConfirm={handleRestorePreSyncBackup}
                    >
                        {#snippet children({ confirming })}
                            <IconHistory size={14} stroke={1.75} />
                            {confirming
                                ? "再次点击以覆盖当前本地数据"
                                : `恢复上次同步前备份（${formatRelativeTime(backup.savedAt, Date.now())} · ${backup.bankCount} 个题库）`}
                        {/snippet}
                    </ConfirmActionButton>
                {:else}
                    <Button
                        variant="outline"
                        size="sm"
                        class="w-full gap-1.5"
                        disabled
                    >
                        <IconHistory size={14} stroke={1.75} />
                        恢复上次同步前备份
                    </Button>
                {/if}
                <ConfirmActionButton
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
                    备份文件「{pendingBackup.fileName}」包含 {pendingBackup.bankCount} 个题库{#if pendingBackup.data.exportedAt > 0}（导出于 {formatAbsoluteTime(pendingBackup.data.exportedAt)}）{/if}。恢复将以备份内容整体覆盖当前本地数据。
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
                onclick={applyPendingBackup}
            >
                覆盖本地
            </Button>
        </Dialog.Footer>
    </Dialog.Content>
</Dialog.Root>
