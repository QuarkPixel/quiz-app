import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRawSnippet, flushSync, mount, unmount } from "svelte";
import ToneSurface from "@/components/shared/ToneSurface.svelte";
import TtsSpeakButton from "@/components/shared/TtsSpeakButton.svelte";
import * as Tooltip from "@/lib/components/ui/tooltip";
import { appTts } from "@/tts";
import { toastStore } from "@/features/toast.svelte";

const DEFAULT_TTS = {
  text: "hello world",
  language: "en" as const,
  requestId: "card-1",
};

let mounted: Array<Record<string, unknown>> = [];
let containers: HTMLElement[] = [];

function createTextChildren(content = "答案内容") {
  return createRawSnippet(() => ({
    render: () => `<span class="card-content">${content}</span>`,
  }));
}

function mountToneSurface(props: Record<string, unknown> = {}): HTMLElement {
  const target = document.createElement("div");
  document.body.appendChild(target);
  containers.push(target);
  const instance = mount(ToneSurface, {
    target,
    props: {
      tts: DEFAULT_TTS,
      children: createTextChildren(),
      ...props,
    },
  });
  mounted.push(instance);
  flushSync();
  return target;
}

function mountSpeakButton(props: Record<string, unknown> = {}): HTMLElement {
  const target = document.createElement("div");
  document.body.appendChild(target);
  containers.push(target);
  const instance = mount(Tooltip.Provider, {
    target,
    props: {
      children: (anchor: Comment) => {
        const childContainer = document.createElement("div");
        anchor.parentNode?.insertBefore(childContainer, anchor);
        const btn = mount(TtsSpeakButton, {
          target: childContainer,
          props: {
            ...DEFAULT_TTS,
            ...props,
          },
        });
        mounted.push(btn);
      },
    } as unknown as Record<string, unknown>,
  });
  mounted.push(instance);
  flushSync();
  return target;
}

beforeEach(() => {
  appTts.status = { kind: "idle" };
  vi.spyOn(appTts, "canPlay").mockReturnValue(true);
});

afterEach(() => {
  for (const instance of mounted.splice(0)) {
    unmount(instance);
  }
  for (const el of containers.splice(0)) {
    el.remove();
  }
  appTts.status = { kind: "idle" };
  vi.restoreAllMocks();
});

describe("ToneSurface TTS interactions & progress state", () => {
  it("triggers toggleSpeak on click and ignores click when text is selected", () => {
    const toggleSpy = vi.spyOn(appTts, "toggleSpeak").mockResolvedValue(true);
    const target = mountToneSurface();
    const surface = target.querySelector<HTMLElement>(".tone-surface")!;

    expect(surface.getAttribute("title")).toBe("点击朗读");
    expect(surface.getAttribute("role")).toBe("button");
    expect(surface.getAttribute("tabindex")).toBe("0");

    // 模拟用户划选文本：不得误触发朗读
    vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "答案",
    } as Selection);
    surface.dispatchEvent(
      new MouseEvent("click", { bubbles: true, detail: 1 }),
    );
    expect(toggleSpy).not.toHaveBeenCalled();

    // 清空选区后正常触发朗读，并且鼠标点击后释放焦点
    vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "",
    } as Selection);
    surface.focus();
    expect(document.activeElement).toBe(surface);

    surface.dispatchEvent(
      new MouseEvent("click", { bubbles: true, detail: 1 }),
    );
    expect(toggleSpy).toHaveBeenCalledTimes(1);
    expect(toggleSpy).toHaveBeenCalledWith(
      DEFAULT_TTS.text,
      DEFAULT_TTS.language,
      DEFAULT_TTS.requestId,
      expect.objectContaining({ onError: expect.any(Function) }),
    );
    expect(document.activeElement).not.toBe(surface);
  });

  it("supports keyboard activation directly on the surface without swallowing child keys", () => {
    const toggleSpy = vi.spyOn(appTts, "toggleSpeak").mockResolvedValue(true);
    const target = mountToneSurface();
    const surface = target.querySelector<HTMLElement>(".tone-surface")!;
    const child = target.querySelector<HTMLElement>(".card-content")!;

    child.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(toggleSpy).not.toHaveBeenCalled();

    const spaceEvent = new KeyboardEvent("keydown", {
      key: " ",
      code: "Space",
      bubbles: true,
      cancelable: true,
    });
    surface.dispatchEvent(spaceEvent);
    expect(spaceEvent.defaultPrevented).toBe(true);
    expect(toggleSpy).toHaveBeenCalledTimes(1);
  });

  it("reflects loading, synthesizing, and playing states with classes and data-tts-active", () => {
    const target = mountToneSurface();
    const surface = target.querySelector<HTMLElement>(".tone-surface")!;

    expect(surface.hasAttribute("data-tts-active")).toBe(false);
    expect(surface.classList.contains("tone-tts-busy")).toBe(false);
    expect(surface.classList.contains("tone-tts-playing")).toBe(false);

    // loading 态
    appTts.status = {
      kind: "loading",
      engine: "en:micro",
      progress: 0.5,
      label: "加载模型",
      requestId: DEFAULT_TTS.requestId,
    };
    flushSync();
    expect(surface.classList.contains("tone-tts-busy")).toBe(true);
    expect(surface.classList.contains("tone-tts-playing")).toBe(false);
    expect(surface.hasAttribute("data-tts-active")).toBe(true);
    expect(surface.getAttribute("title")).toBe("加载模型 50%");

    // synthesizing 态
    appTts.status = {
      kind: "synthesizing",
      engine: "en:micro",
      requestId: DEFAULT_TTS.requestId,
    };
    flushSync();
    expect(surface.classList.contains("tone-tts-busy")).toBe(true);
    expect(surface.classList.contains("tone-tts-playing")).toBe(false);
    expect(surface.hasAttribute("data-tts-active")).toBe(true);
    expect(surface.getAttribute("title")).toBe("正在生成音频");

    // playing 态
    appTts.status = {
      kind: "playing",
      engine: "en:micro",
      requestId: DEFAULT_TTS.requestId,
      durationMs: 1800,
    };
    flushSync();
    expect(surface.classList.contains("tone-tts-busy")).toBe(false);
    expect(surface.classList.contains("tone-tts-playing")).toBe(true);
    expect(surface.hasAttribute("data-tts-active")).toBe(true);
    expect(surface.getAttribute("title")).toBe("停止朗读");
  });

  it("freezes the exiting progress bar on outrostart when playback stops", () => {
    const target = mountToneSurface();

    appTts.status = {
      kind: "playing",
      engine: "en:micro",
      requestId: DEFAULT_TTS.requestId,
      durationMs: 2000,
    };
    flushSync();

    const progress = target.querySelector<HTMLElement>(
      ".tone-surface-progress",
    )!;
    expect(progress).not.toBeNull();
    expect(progress.classList.contains("tone-progress-sweep")).toBe(true);
    expect(progress.classList.contains("tone-progress-frozen")).toBe(false);
    expect(progress.style.getPropertyValue("--tone-progress-ms")).toBe(
      "2000ms",
    );

    // 停止播放触发 outro；在 outrostart 事件时应立即冻结进度条
    appTts.status = { kind: "idle" };
    flushSync();
    progress.dispatchEvent(new Event("outrostart"));
    expect(progress.classList.contains("tone-progress-frozen")).toBe(true);

    // 若在退场期间重新播放，introstart 会移除冻结 class
    progress.dispatchEvent(new Event("introstart"));
    expect(progress.classList.contains("tone-progress-frozen")).toBe(false);
  });

  it("does not leak stale durationMs or sweep class on first frame when switching to system TTS", () => {
    const target = mountToneSurface();

    // 先以离线模型（带 durationMs）播放
    appTts.status = {
      kind: "playing",
      engine: "en:micro",
      requestId: DEFAULT_TTS.requestId,
      durationMs: 2400,
    };
    flushSync();

    let progress = target.querySelector<HTMLElement>(".tone-surface-progress")!;
    expect(progress.classList.contains("tone-progress-sweep")).toBe(true);
    expect(progress.style.getPropertyValue("--tone-progress-ms")).toBe(
      "2400ms",
    );

    // 直接切换到系统语音（无 durationMs），首帧必须立刻切为 indeterminate 且无旧时长
    appTts.status = {
      kind: "playing",
      engine: "system",
      requestId: DEFAULT_TTS.requestId,
    };
    flushSync();

    progress = target.querySelector<HTMLElement>(".tone-surface-progress")!;
    expect(progress.classList.contains("tone-progress-sweep")).toBe(false);
    expect(progress.classList.contains("tone-progress-indeterminate")).toBe(
      true,
    );
    expect(progress.style.getPropertyValue("--tone-progress-ms")).toBe("");
  });
});

describe("TtsSpeakButton integration", () => {
  it("shares status label derivation, stops click propagation, and reports errors via toast", () => {
    const toastSpy = vi.spyOn(toastStore, "show").mockImplementation(() => 0);
    const toggleSpy = vi
      .spyOn(appTts, "toggleSpeak")
      .mockImplementation(async (_text, _lang, _reqId, options) => {
        options?.onError?.("模拟失败");
        return false;
      });
    const parentClick = vi.fn();

    const target = mountSpeakButton();
    target.addEventListener("click", parentClick);

    const button = target.querySelector<HTMLButtonElement>("button")!;
    expect(button.getAttribute("aria-label")).toBe("点击朗读");

    appTts.status = {
      kind: "playing",
      engine: "en:micro",
      requestId: DEFAULT_TTS.requestId,
      durationMs: 1200,
    };
    flushSync();
    expect(button.getAttribute("aria-label")).toBe("停止朗读");

    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(parentClick).not.toHaveBeenCalled();
    expect(toggleSpy).toHaveBeenCalledWith(
      DEFAULT_TTS.text,
      DEFAULT_TTS.language,
      DEFAULT_TTS.requestId,
      expect.objectContaining({ onError: expect.any(Function) }),
    );
    expect(toastSpy).toHaveBeenCalledWith(
      "语音朗读失败",
      "模拟失败",
      "destructive",
    );
  });

  it("hides button when engine cannot play", () => {
    vi.spyOn(appTts, "canPlay").mockReturnValue(false);
    const target = mountSpeakButton();
    expect(target.querySelector("button")).toBeNull();
  });
});
