<script lang="ts">
    import {
        parseRichBlocks,
        parseRichInline,
        type RichBlockNode,
    } from "@/lib/richText";
    import { cn } from "$lib/utils";
    import RichTextInline from "./RichTextInline.svelte";

    interface Props {
        text: string;
        /**
         * - `block`（默认）：支持段落、列表、代码块与行内样式（题干、记忆答案等）。
         * - `inline`：仅渲染行内样式与换行，不引入块级间距（选项、活动池等）。
         */
        inline?: boolean;
        class?: string;
    }

    let { text, inline = false, class: className }: Props = $props();

    const inlineNodes = $derived(inline ? parseRichInline(text) : []);
    const blockNodes = $derived(inline ? [] : parseRichBlocks(text));
</script>

{#snippet renderListItems(items: RichBlockNode[][])}
    {#each items as item, itemIndex (itemIndex)}
        {#if item.length === 1 && item[0].kind === "paragraph"}
            <li class="whitespace-pre-wrap">
                <RichTextInline nodes={item[0].children} />
            </li>
        {:else}
            <li class="space-y-1">
                {#each item as child, childIndex (childIndex)}
                    {@render renderBlock(child)}
                {/each}
            </li>
        {/if}
    {/each}
{/snippet}

{#snippet renderBlock(block: RichBlockNode)}
    {#if block.kind === "paragraph"}
        <p class="whitespace-pre-wrap">
            <RichTextInline nodes={block.children} />
        </p>
    {:else if block.kind === "code"}
        <pre
            class="bg-muted/70 text-foreground overflow-x-auto overflow-y-hidden rounded-md px-3 py-2 font-mono text-xs leading-relaxed"
        ><code>{block.text}</code></pre>
    {:else if block.kind === "list"}
        {#if block.ordered}
            <ol start={block.start} class="list-decimal space-y-1 pl-5">
                {@render renderListItems(block.items)}
            </ol>
        {:else}
            <ul class="list-disc space-y-1 pl-5">
                {@render renderListItems(block.items)}
            </ul>
        {/if}
    {/if}
{/snippet}

{#if inline}
    <span class={cn("break-words whitespace-pre-wrap", className)}>
        <RichTextInline nodes={inlineNodes} />
    </span>
{:else if blockNodes.length === 1 && blockNodes[0].kind === "paragraph"}
    <div class={cn("break-words whitespace-pre-wrap", className)}>
        <RichTextInline nodes={blockNodes[0].children} />
    </div>
{:else}
    <div class={cn("flex flex-col gap-2 break-words", className)}>
        {#each blockNodes as block, index (index)}
            {@render renderBlock(block)}
        {/each}
    </div>
{/if}
