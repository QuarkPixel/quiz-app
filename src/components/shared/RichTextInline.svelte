<script lang="ts">
    import type { RichInlineNode } from "@/lib/richText";
    import RichTextInline from "./RichTextInline.svelte";

    let { nodes }: { nodes: readonly RichInlineNode[] } = $props();
</script>

{#each nodes as node, index (index)}
    {#if node.kind === "text"}
        {node.text}
    {:else if node.kind === "br"}
        <br />
    {:else if node.kind === "strong"}
        <strong class="font-semibold">
            <RichTextInline nodes={node.children} />
        </strong>
    {:else if node.kind === "em"}
        <em class="italic">
            <RichTextInline nodes={node.children} />
        </em>
    {:else if node.kind === "del"}
        <del class="line-through opacity-75">
            <RichTextInline nodes={node.children} />
        </del>
    {:else if node.kind === "code"}
        <code
            class="bg-muted text-foreground rounded px-1 py-0.5 font-mono text-[0.9em]"
            >{node.text}</code
        >
    {/if}
{/each}
