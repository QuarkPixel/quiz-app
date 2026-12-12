import type { Question } from "@/types";

/**
 * 总览列表的多选状态控制器。
 *
 * 供刷题总览与记忆总览共用，统一管理勾选集合、全选/反选与清空。
 */
export class OverviewSelection<T extends Question = Question> {
    ids = $state<Set<string>>(new Set());

    has(id: string): boolean {
        return this.ids.has(id);
    }

    selectedFrom(visible: readonly T[]): T[] {
        return visible.filter((q) => this.ids.has(q.id));
    }

    allSelected(visible: readonly T[]): boolean {
        return visible.length > 0 && this.selectedFrom(visible).length === visible.length;
    }

    toggle(id: string): void {
        const next = new Set(this.ids);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        this.ids = next;
    }

    toggleAll(visible: readonly T[]): void {
        if (this.allSelected(visible)) {
            this.ids = new Set();
        } else {
            this.ids = new Set(visible.map((q) => q.id));
        }
    }

    clear(): void {
        if (this.ids.size > 0) {
            this.ids = new Set();
        }
    }
}
