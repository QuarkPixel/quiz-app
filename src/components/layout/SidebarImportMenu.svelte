<script lang="ts">
    import * as Sidebar from "$lib/components/ui/sidebar";
    import * as DropdownMenu from "$lib/components/ui/dropdown-menu";
    import { BANK_PROMPT_META, BANK_PROMPT_MODES } from "@/features/bankPrompts";
    import type { BankMode } from "@/types";
    import IconAddSquare from "@tabler/icons-svelte/icons/code-variable-plus";
    import IconClipboard from "@tabler/icons-svelte/icons/clipboard";
    import IconFileImport from "@tabler/icons-svelte/icons/file-import";
    import IconPromptCopy from "@tabler/icons-svelte/icons/message-circle-share";

    interface Props {
        disabled: boolean;
        onImportFile: () => void;
        onImportClipboard: () => void;
        onCopyPrompt: (mode: BankMode) => void;
    }

    let {
        disabled,
        onImportFile,
        onImportClipboard,
        onCopyPrompt,
    }: Props = $props();
</script>

<DropdownMenu.Root>
    <DropdownMenu.Trigger {disabled}>
        {#snippet child({ props })}
            <Sidebar.GroupAction {...props} title="导入题库">
                <IconAddSquare size={16} stroke={1.75} />
                <span class="sr-only">导入题库</span>
            </Sidebar.GroupAction>
        {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content side="right" align="start" class="w-60">
        <DropdownMenu.Item {disabled} onSelect={onImportFile}>
            <IconFileImport size={14} stroke={1.75} />
            <span>从文件导入</span>
        </DropdownMenu.Item>
        <DropdownMenu.Item {disabled} onSelect={onImportClipboard}>
            <IconClipboard size={14} stroke={1.75} />
            <span>从剪贴板导入</span>
        </DropdownMenu.Item>
        <DropdownMenu.Separator />
        <DropdownMenu.Sub>
            <DropdownMenu.SubTrigger
                class="text-muted-foreground justify-end text-right text-xs"
                {disabled}
            >
                <span>复制 Prompt</span>
                <IconPromptCopy size={12} stroke={1.75} />
            </DropdownMenu.SubTrigger>
            <DropdownMenu.SubContent class="w-56">
                {#each BANK_PROMPT_MODES as mode (mode)}
                    {@const meta = BANK_PROMPT_META[mode]}
                    <DropdownMenu.Item
                        class="gap-2"
                        onSelect={() => onCopyPrompt(mode)}
                    >
                        <meta.icon size={14} stroke={1.75} />
                        <span class="flex min-w-0 flex-col">
                            <span>{meta.label}</span>
                            <span class="text-muted-foreground text-[11px]">
                                {meta.description}
                            </span>
                        </span>
                    </DropdownMenu.Item>
                {/each}
            </DropdownMenu.SubContent>
        </DropdownMenu.Sub>
    </DropdownMenu.Content>
</DropdownMenu.Root>
