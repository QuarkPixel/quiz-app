<script lang="ts">
    import { hashQuestionsJson } from "$lib/hash";
    import type { Bank } from "@/source/types";

    interface Props {
        /** 当前题库（展示其随机 ID 与按题目内容计算的 SHA-1 前 16 位哈希） */
        bank: Bank;
    }

    let { bank }: Props = $props();

    let contentHash = $state<string | null>(null);

    // 按当前题库的 questions 异步计算内容哈希；题库切换或原地编辑题目后自动刷新
    $effect(() => {
        const questions = bank.questions;
        let cancelled = false;

        void hashQuestionsJson(JSON.stringify(questions)).then((next) => {
            if (!cancelled) contentHash = next;
        });

        return () => {
            cancelled = true;
        };
    });
</script>

<div
    class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 leading-none"
>
    <span class="inline-flex items-baseline gap-1.5">
        <span
            class="text-muted-foreground/50 select-none text-[9px] font-semibold tracking-[0.22em] uppercase"
        >
            ID
        </span>
        <span
            class="text-muted-foreground/75 select-all font-mono text-[10px] tracking-[0.08em] uppercase"
        >
            {bank.hash}
        </span>
    </span>
    {#if contentHash !== null}
        <span class="inline-flex items-baseline gap-1.5">
            <span
                class="text-muted-foreground/50 select-none text-[9px] font-semibold tracking-[0.22em] uppercase"
            >
                HASH
            </span>
            <span
                class="text-muted-foreground/75 select-all font-mono text-[10px] tracking-[0.08em] uppercase"
            >
                {contentHash}
            </span>
        </span>
    {/if}
</div>
