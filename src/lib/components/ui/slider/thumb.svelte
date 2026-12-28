<script lang="ts">
  import { Slider as SliderPrimitive } from "bits-ui";
  import { cn } from "$lib/utils.js";

  let {
    ref = $bindable(null),
    index,
    class: className,
    ...restProps
  }: SliderPrimitive.ThumbProps = $props();
</script>

<SliderPrimitive.Thumb
  bind:ref
  {index}
  data-slot="slider-thumb"
  class={cn(
    "block size-4 shrink-0 rounded-full border border-primary bg-white shadow-sm ring-ring/50 transition-[color,box-shadow] hover:ring-4 focus-visible:ring-4 focus-visible:outline-hidden disabled:pointer-events-none disabled:opacity-50",
    className,
  )}
  {...restProps}
/>
