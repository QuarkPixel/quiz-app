<script lang="ts">
    import * as Tooltip from "$lib/components/ui/tooltip";
    import QuestionEditorDialog from "@/components/overview/QuestionEditorDialog.svelte";
    import type { BankMode, Question } from "@/types";

    interface Props {
        open: boolean;
        onOpenChange: (open: boolean) => void;
        mode: BankMode;
        question: Question | null;
        existingQuestions: readonly { id: string }[];
        canDelete: boolean;
        onSave: (originalId: string | null, next: Question) => string | null;
        onDelete?: (id: string) => string | null;
    }

    let props: Props = $props();
</script>

<Tooltip.Provider delayDuration={0}>
    <QuestionEditorDialog {...props} />
</Tooltip.Provider>
