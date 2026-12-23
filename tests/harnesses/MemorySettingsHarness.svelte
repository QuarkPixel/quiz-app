<script lang="ts">
    /**
     * 记忆模式设置面板（`MemorySettings.svelte`）的测试外壳。
     *
     * 面板要 `MemorySession` 与 `QuizSource` 两个上下文（后者由里面的 `BankNameSetting` 用），
     * 以及 `Tooltip.Provider`。应用里外层弹窗壳由 `LazyDialog` 承担，这里直接挂载内容体。
     */
    import { untrack } from "svelte";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import MemorySettings from "@/components/settings/MemorySettings.svelte";
    import { provideMemorySession } from "@/features/memory/context";
    import { provideQuizSource } from "@/source/context";
    import type { MemorySession } from "@/features/memory/MemorySession.svelte";
    import type { QuizSource } from "@/source/types";

    interface Props {
        session: MemorySession;
        source: QuizSource;
        bankId: string;
        bankName: string;
    }

    let { session, source, bankId, bankName }: Props = $props();

    provideMemorySession(untrack(() => session));
    provideQuizSource(untrack(() => source));
</script>

<!-- 与 App.svelte 的层级一致：面板底下的 bits-ui 原语可能需要 Provider -->
<Tooltip.Provider delayDuration={0}>
    <MemorySettings {bankId} {bankName} />
</Tooltip.Provider>
