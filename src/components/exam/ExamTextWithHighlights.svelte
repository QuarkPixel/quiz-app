<script lang="ts">
  import type { ExamHighlight } from "@/types";
  import RichText from "@/components/shared/RichText.svelte";
  import { cn } from "$lib/utils";

  interface Props {
    text: string;
    target: string;
    highlights?: readonly ExamHighlight[];
    inline?: boolean;
    class?: string;
    onHighlightClick?: (highlight: ExamHighlight, event: MouseEvent) => void;
  }

  let {
    text,
    target,
    highlights = [],
    inline = false,
    class: className,
    onHighlightClick,
  }: Props = $props();

  type TextSegment =
    | { kind: "plain"; text: string }
    | { kind: "highlight"; text: string; highlight: ExamHighlight };

  const targetHighlights = $derived(
    highlights.filter((h) => h.target === target),
  );

  function resolveRange(
    source: string,
    h: ExamHighlight,
  ): { start: number; end: number } | null {
    const len = source.length;
    if (len === 0) return null;

    if (
      h.start >= 0 &&
      h.end <= len &&
      h.end > h.start &&
      (!h.text || source.slice(h.start, h.end) === h.text)
    ) {
      return { start: h.start, end: h.end };
    }

    if (h.text) {
      const idx = source.indexOf(h.text);
      if (idx !== -1) {
        return { start: idx, end: idx + h.text.length };
      }
    }

    const start = Math.max(0, Math.min(len, h.start));
    const end = Math.max(start, Math.min(len, h.end));
    return end > start ? { start, end } : null;
  }

  const segments = $derived.by<TextSegment[]>(() => {
    if (targetHighlights.length === 0) return [];

    const resolved = targetHighlights
      .map((h) => {
        const range = resolveRange(text, h);
        return range ? { ...range, highlight: h } : null;
      })
      .filter(
        (
          item,
        ): item is { start: number; end: number; highlight: ExamHighlight } =>
          item !== null,
      )
      .sort((a, b) => a.start - b.start || a.end - b.end);

    if (resolved.length === 0) return [];

    const result: TextSegment[] = [];
    let cursor = 0;

    for (const item of resolved) {
      const start = Math.max(cursor, item.start);
      if (item.end <= start) continue;

      if (start > cursor) {
        result.push({ kind: "plain", text: text.slice(cursor, start) });
      }
      result.push({
        kind: "highlight",
        text: text.slice(start, item.end),
        highlight: item.highlight,
      });
      cursor = item.end;
    }

    if (cursor < text.length) {
      result.push({ kind: "plain", text: text.slice(cursor) });
    }

    return result;
  });

  function handleMarkClick(highlight: ExamHighlight, event: MouseEvent): void {
    event.stopPropagation();
    onHighlightClick?.(highlight, event);
  }
</script>

{#if segments.length === 0}
  <span data-highlight-target={target} class={cn("block", inline && "inline")}>
    <RichText {text} {inline} class={className} />
  </span>
{:else}
  <svelte:element
    this={inline ? "span" : "div"}
    data-highlight-target={target}
    class={cn("wrap-break-word whitespace-pre-wrap", className)}
  >
    {#each segments as seg, idx (seg.kind === "highlight" ? `${seg.highlight.id}:${idx}` : `p:${idx}`)}
      {#if seg.kind === "highlight"}
        <mark class="exam-highlight-mark">
          <button
            type="button"
            data-highlight-id={seg.highlight.id}
            aria-label="点击取消勾画"
            class="font-inherit inline cursor-pointer border-0 bg-transparent p-0 text-left text-inherit"
            onclick={(e) => handleMarkClick(seg.highlight, e)}
          >
            {seg.text}
          </button>
        </mark>
      {:else}
        {seg.text}
      {/if}
    {/each}
  </svelte:element>
{/if}

<style>
  .exam-highlight-mark {
    border-radius: 3px;
    padding-inline: 0.125rem;
    background-color: color-mix(in oklab, var(--warning) 30%, transparent);
    box-decoration-break: clone;
    -webkit-box-decoration-break: clone;
    transition: background-color 150ms var(--ease-out);
  }

  .exam-highlight-mark:hover {
    background-color: color-mix(in oklab, var(--warning) 48%, transparent);
  }

  @media (prefers-reduced-motion: reduce) {
    .exam-highlight-mark {
      transition-duration: 0ms;
    }
  }
</style>
