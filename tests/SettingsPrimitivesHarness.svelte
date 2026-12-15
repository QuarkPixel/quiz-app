<script lang="ts" module>
    import { LazyComponent } from "@/lib/lazyComponent.svelte";
    import LazyDialogChild from "./LazyDialogChild.svelte";

    const readyChildLoader = new LazyComponent<{ label?: string }>(() =>
        Promise.resolve({ default: LazyDialogChild }),
    );
    void readyChildLoader.load();
</script>

<script lang="ts">
    /**
     * 共享设置基元（`LazyDialog` / `SettingsSection` / `SettingNumberRow`）的测试外壳。
     *
     * 为什么非要一个外壳：`SettingNumberRow.value` 和 `LazyDialog.open` 都是 `$bindable`，
     * 「子组件把值写回父组件」这件事只有在**真的有一个持有状态的父组件**时才测得出来——
     * 单独 mount 组件时绑定断没断看不出来。所以外壳自己持有 `value` / `open`、用 `bind:` 接上，
     * 并把父状态渲染到 `[data-probe]` 的属性上：测试断言的是**父状态**，
     * 而不是组件自己的 DOM（后者会把「绑定断了」也测成通过）。
     */
    import * as Tooltip from "$lib/components/ui/tooltip";
    import { untrack } from "svelte";
    import SettingNumberRow from "@/components/settings/SettingNumberRow.svelte";
    import LazyDialog from "@/components/shared/LazyDialog.svelte";
    import SettingsSection from "@/components/settings/SettingsSection.svelte";

    interface Props {
        kind: "number-row" | "section" | "dialog";
        /** number-row：透传给组件的 id / 标签 / 边界 / 初值 */
        id?: string;
        label?: string;
        min?: number;
        max?: number;
        initialValue?: number;
        /** number-row：要不要挂那个彩色装饰 */
        decoration?: boolean;
        /** section：额外 class（用来验证 `gap-3` 能盖掉默认的 `gap-2.5`） */
        sectionClass?: string;
        /** dialog：父组件持有的初始 open */
        initialOpen?: boolean;
    }

    let {
        kind,
        id = "row",
        label = "设置项",
        min = 0,
        max = 100,
        initialValue = 3,
        decoration = false,
        sectionClass = undefined,
        initialOpen = false,
    }: Props = $props();

    // ── 父状态：`$bindable` 的另一端 ──────────────────────────────────
    let value = $state(untrack(() => initialValue));
    let open = $state(untrack(() => initialOpen));
    let changeCalls = $state(0);
</script>

{#snippet decorationMark()}
    <span data-decoration>装饰</span>
{/snippet}

<!-- 与 App.svelte 的层级一致：这些基元底下是 bits-ui -->
<Tooltip.Provider delayDuration={0}>
    <div
        data-probe
        data-value={value}
        data-open={String(open)}
        data-change-calls={String(changeCalls)}
    >
        {#if kind === "number-row"}
            <SettingNumberRow
                {id}
                {label}
                {min}
                {max}
                bind:value
                onChange={() => (changeCalls += 1)}
                children={decoration ? decorationMark : undefined}
            />
        {:else if kind === "section"}
            <SettingsSection title="学习算法" class={sectionClass}>
                <p data-section-child>小节内容</p>
            </SettingsSection>
        {:else}
            <button data-parent-open onclick={() => (open = true)}>父组件置真</button>
            <button data-parent-close onclick={() => (open = false)}>父组件置假</button>

            <LazyDialog bind:open loader={readyChildLoader} title="当前题库设置">
                {#snippet children(Child)}
                    <Child />
                {/snippet}
            </LazyDialog>
        {/if}
    </div>
</Tooltip.Provider>
