<script lang="ts">
    import type { DocInlineNode } from "@/lib/docMarkdown";
    import DocMarkdownInline from "./DocMarkdownInline.svelte";
    import IconExternalLink from "@tabler/icons-svelte/icons/external-link";

    interface Props {
        nodes: readonly DocInlineNode[];
    }

    let { nodes }: Props = $props();
</script>

{#each nodes as node, index (index)}
    {#if node.kind === "text"}
        {node.text}
    {:else if node.kind === "br"}
        <br />
    {:else if node.kind === "strong"}
        <strong class="text-foreground font-semibold">
            <DocMarkdownInline nodes={node.children} />
        </strong>
    {:else if node.kind === "em"}
        <em class="italic">
            <DocMarkdownInline nodes={node.children} />
        </em>
    {:else if node.kind === "del"}
        <del class="line-through opacity-75">
            <DocMarkdownInline nodes={node.children} />
        </del>
    {:else if node.kind === "code"}
        <code
            class="bg-muted text-foreground rounded px-1.5 py-0.5 font-mono text-[0.85em]"
            >{node.text}</code
        >
    {:else if node.kind === "link"}
        <a
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
            class="text-foreground inline-flex items-baseline gap-0.5 underline decoration-foreground/30 underline-offset-3 transition-colors hover:decoration-foreground"
        >
            <DocMarkdownInline nodes={node.children} />
            <IconExternalLink
                size={12}
                stroke={1.75}
                class="inline shrink-0 translate-y-[1px] opacity-65"
                aria-hidden="true"
            />
        </a>
    {/if}
{/each}
