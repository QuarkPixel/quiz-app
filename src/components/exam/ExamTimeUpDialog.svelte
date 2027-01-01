<script lang="ts">
  import { attachOverlaySound } from "@/sound";
  import * as Dialog from "$lib/components/ui/dialog";
  import { Button } from "$lib/components/ui/button";
  import IconClockExclamation from "@tabler/icons-svelte/icons/clock-exclamation";

  interface Props {
    open: boolean;
    onSubmit: () => void;
    onContinue: () => void;
  }

  let { open, onSubmit, onContinue }: Props = $props();

  let skipNextCloseSound = false;

  attachOverlaySound(() => open, {
    skipClose: () => {
      const skip = skipNextCloseSound;
      skipNextCloseSound = false;
      return skip;
    },
  });

  function handleSubmitClick(): void {
    // 交卷时外层会播放 `round-complete`，跳过本次 `dialog-close` 避免叠音
    skipNextCloseSound = true;
    onSubmit();
  }
</script>

<Dialog.Root
  {open}
  onOpenChange={(next) => {
    if (!next) onContinue();
  }}
>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <div class="flex items-center gap-2.5">
        <span
          class="flex size-9 shrink-0 items-center justify-center rounded-full bg-destructive/12 text-destructive"
          aria-hidden="true"
        >
          <IconClockExclamation size={20} stroke={1.75} />
        </span>
        <Dialog.Title>考试时间已到</Dialog.Title>
      </div>
      <Dialog.Description class="pt-1 leading-relaxed">
        已到达设定考试时长。您可以立即交卷进入批改，或继续作答；继续作答后计时器将转为红色提示，不会强制交卷。
      </Dialog.Description>
    </Dialog.Header>
    <Dialog.Footer class="gap-2 sm:gap-2">
      <Button variant="outline" onclick={onContinue}>继续考试</Button>
      <Button onclick={handleSubmitClick}>直接交卷</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
