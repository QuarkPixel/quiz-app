<script lang="ts">
  import { untrack } from "svelte";
  import * as Tooltip from "$lib/components/ui/tooltip";
  import ExamOverview, {
    type ExamOverviewMode,
  } from "@/components/overview/ExamOverview.svelte";
  import { provideExamSession } from "@/features/exam/context";
  import { provideQuizSource } from "@/source/context";
  import type { ExamSession } from "@/features/exam/ExamSession.svelte";
  import type { QuizSource } from "@/source/types";

  interface Props {
    session: ExamSession;
    source: QuizSource;
    mode: ExamOverviewMode;
    bankName: string;
  }

  let { session, source, mode, bankName }: Props = $props();

  provideExamSession(untrack(() => session));
  provideQuizSource(untrack(() => source));
</script>

<Tooltip.Provider delayDuration={0}>
  <div class="flex h-[640px] flex-col">
    <ExamOverview {mode} {bankName} />
  </div>
</Tooltip.Provider>
