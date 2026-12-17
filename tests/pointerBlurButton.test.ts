import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, unmount } from "svelte";
import PointerBlurButton, {
    blurPointerActivatedButton,
} from "../src/lib/components/PointerBlurButton.svelte";
import CopyQuestionButton from "../src/components/quiz/CopyQuestionButton.svelte";
import * as Tooltip from "../src/lib/components/ui/tooltip";

let mounted: Array<Record<string, unknown>> = [];
let containers: HTMLElement[] = [];

function mountComponent<P extends Record<string, unknown>>(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    Component: any,
    props: P,
): HTMLElement {
    const target = document.createElement("div");
    document.body.appendChild(target);
    containers.push(target);
    const instance = mount(Component, { target, props });
    mounted.push(instance);
    return target;
}

afterEach(() => {
    for (const instance of mounted.splice(0)) {
        unmount(instance);
    }
    for (const el of containers.splice(0)) {
        el.remove();
    }
});

describe("blurPointerActivatedButton", () => {
    it("指针点击触发的 click 会释放按钮焦点", () => {
        const button = document.createElement("button");
        const blur = vi.spyOn(button, "blur");

        button.addEventListener("click", blurPointerActivatedButton);
        button.dispatchEvent(new MouseEvent("click", { detail: 1 }));

        expect(blur).toHaveBeenCalledOnce();
    });

    it("键盘触发的 click 保留按钮焦点", () => {
        const button = document.createElement("button");
        const blur = vi.spyOn(button, "blur");

        button.addEventListener("click", blurPointerActivatedButton);
        button.dispatchEvent(new MouseEvent("click", { detail: 0 }));

        expect(blur).not.toHaveBeenCalled();
    });
});

describe("PointerBlurButton", () => {
    it("指针点击后失焦并触发 onclick", () => {
        const onclick = vi.fn();
        const container = mountComponent(PointerBlurButton, {
            onclick,
            "aria-label": "测试按钮",
        });

        const button = container.querySelector("button")!;
        expect(button.dataset.slot).toBe("button");
        button.focus();
        expect(document.activeElement).toBe(button);

        button.dispatchEvent(
            new MouseEvent("click", { bubbles: true, detail: 1 }),
        );

        expect(onclick).toHaveBeenCalledOnce();
        expect(document.activeElement).not.toBe(button);
    });

    it("键盘触发的 click 保留焦点并触发 onclick", () => {
        const onclick = vi.fn();
        const container = mountComponent(PointerBlurButton, {
            onclick,
            "aria-label": "测试按钮",
        });

        const button = container.querySelector("button")!;
        button.focus();
        expect(document.activeElement).toBe(button);

        button.dispatchEvent(
            new MouseEvent("click", { bubbles: true, detail: 0 }),
        );

        expect(onclick).toHaveBeenCalledOnce();
        expect(document.activeElement).toBe(button);
    });

    it("unstyled 模式不注入默认 button 样式和 data-slot，但仍释放指针焦点", () => {
        const onclick = vi.fn();
        const container = mountComponent(PointerBlurButton, {
            unstyled: true,
            class: "custom-option",
            onclick,
        });

        const button = container.querySelector("button")!;
        expect(button.dataset.slot).toBeUndefined();
        expect(button.className).toBe("custom-option");
        button.focus();

        button.dispatchEvent(
            new MouseEvent("click", { bubbles: true, detail: 1 }),
        );

        expect(onclick).toHaveBeenCalledOnce();
        expect(document.activeElement).not.toBe(button);
    });

    it("CopyQuestionButton 在指针点击后释放焦点，不拦截后续快捷键", () => {
        const onclick = vi.fn();
        const target = document.createElement("div");
        document.body.appendChild(target);
        containers.push(target);

        // Tooltip.Provider 需要包裹 CopyQuestionButton（内含 Tooltip.Root）
        const instance = mount(Tooltip.Provider, {
            target,
            props: {
                children: (anchor: Comment) => {
                    const childContainer = document.createElement("div");
                    anchor.parentNode?.insertBefore(childContainer, anchor);
                    const btn = mount(CopyQuestionButton, {
                        target: childContainer,
                        props: { status: "idle", onclick },
                    });
                    mounted.push(btn);
                },
            } as unknown as Record<string, unknown>,
        });
        mounted.push(instance);

        const button = target.querySelector("button")!;
        button.focus();
        expect(document.activeElement).toBe(button);

        button.dispatchEvent(
            new MouseEvent("click", { bubbles: true, detail: 1 }),
        );

        expect(onclick).toHaveBeenCalledOnce();
        expect(document.activeElement).not.toBe(button);
    });
});
