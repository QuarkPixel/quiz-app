<script lang="ts">
    interface Props {
        /** 标签文案（如 `ID` / `HASH`） */
        label: string;
        /** 显示值（如 16 位题库 ID 或内容哈希） */
        value: string;
        /** 额外容器类名 */
        class?: string;
    }

    let { label, value, class: className = "" }: Props = $props();
</script>

<span class="inline-flex items-baseline gap-1.5 leading-none {className}">
    <span
        class="font-display-accent text-muted-foreground/50 select-none text-[8px] font-semibold tracking-[0.18em] uppercase"
    >
        {label}
    </span>
    <span
        class="font-display-accent text-muted-foreground/75 select-all text-[10px] font-normal tracking-[0.08em] uppercase"
    >
        {value}
    </span>
</span>
