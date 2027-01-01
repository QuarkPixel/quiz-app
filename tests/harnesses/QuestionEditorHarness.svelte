<script lang="ts">
  import type { ComponentProps } from "svelte";
  import * as Tooltip from "$lib/components/ui/tooltip";
  import QuestionEditorDialog from "@/components/overview/QuestionEditorDialog.svelte";

  type Props = ComponentProps<typeof QuestionEditorDialog>;

  let props: Props = $props();
</script>

<Tooltip.Provider delayDuration={0}>
  <QuestionEditorDialog {...props} />
</Tooltip.Provider>
