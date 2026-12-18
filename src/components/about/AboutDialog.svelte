<script lang="ts">
    import iconMonoRaw from "/assets/icons/icon-mono.svg?raw";
    import logoRaw from "/assets/icons/logo.svg?raw";
    import aboutMarkdown from "./about.md?raw";
    import { parseDocMarkdown, type DocBlockNode } from "@/lib/docMarkdown";
    import DocMarkdownInline from "./DocMarkdownInline.svelte";
    import IconBrandGithub from "@tabler/icons-svelte/icons/brand-github";
    import IconExternalLink from "@tabler/icons-svelte/icons/external-link";

    const PROJECT_URL = "https://github.com/QuarkPixel/quiz-app";
    const PROJECT_REPO = "QuarkPixel/quiz-app";

    const blocks = parseDocMarkdown(aboutMarkdown);
</script>

{#snippet renderListItems(items: DocBlockNode[][])}
    {#each items as item, itemIndex (itemIndex)}
        {#if item.length === 1 && item[0].kind === "paragraph"}
            <li class="leading-relaxed">
                <DocMarkdownInline nodes={item[0].children} />
            </li>
        {:else}
            <li class="space-y-1.5 leading-relaxed">
                {#each item as child, childIndex (childIndex)}
                    {@render renderBlock(child)}
                {/each}
            </li>
        {/if}
    {/each}
{/snippet}

{#snippet renderBlock(block: DocBlockNode)}
    {#if block.kind === "heading"}
        {#if block.depth === 2}
            <h2
                class="text-foreground mt-5 first:mt-0 border-b pb-1.5 text-base font-semibold tracking-tight"
            >
                <DocMarkdownInline nodes={block.children} />
            </h2>
        {:else}
            <h3 class="text-foreground mt-3 text-sm font-semibold">
                <DocMarkdownInline nodes={block.children} />
            </h3>
        {/if}
    {:else if block.kind === "paragraph"}
        <p class="text-muted-foreground text-sm leading-relaxed">
            <DocMarkdownInline nodes={block.children} />
        </p>
    {:else if block.kind === "blockquote"}
        <blockquote
            class="border-border bg-muted/40 text-muted-foreground flex flex-col gap-1.5 rounded-r-md border-l-2 px-3.5 py-2.5 text-xs leading-relaxed"
        >
            {#each block.blocks as child, index (index)}
                {@render renderBlock(child)}
            {/each}
        </blockquote>
    {:else if block.kind === "code"}
        <pre
            class="bg-muted/70 text-foreground overflow-x-auto overflow-y-hidden rounded-lg px-3.5 py-2.5 font-mono text-xs leading-relaxed"
        ><code>{block.text}</code></pre>
    {:else if block.kind === "list"}
        {#if block.ordered}
            <ol
                start={block.start}
                class="text-muted-foreground list-decimal space-y-1.5 pl-5 text-sm"
            >
                {@render renderListItems(block.items)}
            </ol>
        {:else}
            <ul
                class="text-muted-foreground list-disc space-y-1.5 pl-5 text-sm"
            >
                {@render renderListItems(block.items)}
            </ul>
        {/if}
    {:else if block.kind === "table"}
        <div class="overflow-x-auto overflow-y-hidden rounded-lg border">
            <table class="w-full border-collapse text-left text-xs">
                <thead class="bg-muted/60 text-foreground">
                    <tr>
                        {#each block.headers as cell, cellIndex (cellIndex)}
                            <th class="border-b px-3 py-2 font-medium">
                                <DocMarkdownInline nodes={cell} />
                            </th>
                        {/each}
                    </tr>
                </thead>
                <tbody class="divide-y">
                    {#each block.rows as row, rowIndex (rowIndex)}
                        <tr>
                            {#each row as cell, cellIndex (cellIndex)}
                                <td
                                    class="text-muted-foreground px-3 py-2 align-top leading-relaxed"
                                >
                                    <DocMarkdownInline nodes={cell} />
                                </td>
                            {/each}
                        </tr>
                    {/each}
                </tbody>
            </table>
        </div>
    {:else if block.kind === "hr"}
        <hr class="border-border my-2" />
    {/if}
{/snippet}

<!--
    顶部全宽品牌横幅：高度约 4–5 行，占满弹窗宽度，居中呈现 Logo 与项目地址。
    外层由 LazyDialog(variant="about") 提供无内边距 ScrollFade，横幅与正文一同顺滑滚动。
-->
<section
    class="about-hero flex w-full flex-col items-center justify-center gap-3.5 border-b px-6 py-8 text-center select-none sm:py-10"
    aria-label="项目标识与链接"
>
    <div class="text-foreground flex items-center justify-center gap-3.5">
        <div
            class="flex size-10 shrink-0 items-center justify-center sm:size-11 [&_svg]:size-9 sm:[&_svg]:size-10"
            aria-hidden="true"
        >
            {@html iconMonoRaw}
        </div>
        <div
            class="[&_svg]:h-7 [&_svg]:w-auto sm:[&_svg]:h-8"
            role="img"
            aria-label="Quiz! aPP."
        >
            {@html logoRaw}
        </div>
    </div>

    <p class="text-muted-foreground text-xs sm:text-sm">
        基于间隔重复算法的本地题库刷题与记忆工具
    </p>

    <a
        href={PROJECT_URL}
        target="_blank"
        rel="noopener noreferrer"
        class="bg-background/80 text-foreground/85 hover:bg-background hover:text-foreground focus-visible:ring-ring/50 inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2"
    >
        <IconBrandGithub size={14} stroke={1.75} aria-hidden="true" />
        <span>{PROJECT_REPO}</span>
        <IconExternalLink size={12} stroke={1.75} aria-hidden="true" />
    </a>
</section>

<article class="flex flex-col gap-3 px-6 py-5 sm:px-7 sm:py-6">
    {#each blocks as block, index (index)}
        {@render renderBlock(block)}
    {/each}
</article>

<style>
    .about-hero {
        --hero-dot: var(--muted);
        --hero-dot-soft: color-mix(in oklch, var(--muted) 20%, transparent);
        background-color: var(--card);
        background-image:
            radial-gradient(var(--hero-dot) 15%, transparent 16%),
            radial-gradient(var(--hero-dot) 15%, transparent 16%),
            radial-gradient(var(--hero-dot-soft) 15%, transparent 20%),
            radial-gradient(var(--hero-dot-soft) 15%, transparent 20%);
        background-position:
            0 0,
            5px 5px,
            0 1px,
            5px 6px;
        background-size: 10px 10px;
    }
</style>
