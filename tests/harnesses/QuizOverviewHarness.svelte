<script lang="ts" module>
    import { LazyComponent } from "@/lib/lazyComponent.svelte";
    import QuizOverview from "@/components/overview/QuizOverview.svelte";

    const quizOverviewLoader = new LazyComponent<{
        focusId?: string | null;
        onFocusHandled?: () => void;
    }>(() => Promise.resolve({ default: QuizOverview }));
    void quizOverviewLoader.load();
</script>

<script lang="ts">
    import { untrack } from "svelte";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import LazyDialog from "@/components/shared/LazyDialog.svelte";
    import { provideQuizSession } from "@/quiz/session/context";
    import { provideQuizSource } from "@/source/context";
    import type { QuizSession } from "@/quiz/session/QuizSession.svelte";
    import type { QuizSource } from "@/source/types";

    interface Props {
        session: QuizSession;
        source: QuizSource;
    }

    let { session, source }: Props = $props();

    provideQuizSession(untrack(() => session));
    provideQuizSource(untrack(() => source));

    let open = $state(true);

    export function setOpen(value: boolean): void {
        open = value;
    }
</script>

<Tooltip.Provider delayDuration={0}>
    <LazyDialog
        {open}
        onOpenChange={(value) => (open = value)}
        loader={quizOverviewLoader}
        variant="wide"
        title="总览"
    >
        {#snippet children(Overview)}
            <Overview />
        {/snippet}
    </LazyDialog>
</Tooltip.Provider>
