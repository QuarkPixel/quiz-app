import { untrack } from "svelte";
import type { Question } from "@/types";

/**
 * 总览列表的多选状态控制器。
 *
 * 供刷题总览与记忆总览共用，统一管理勾选集合、全选/反选、
 * 单条删除/改号同步与可见集合裁剪。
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

    remove(id: string): void {
        const current = untrack(() => this.ids);
        if (!current.has(id)) return;
        const next = new Set(current);
        next.delete(id);
        this.ids = next;
    }

    replaceId(oldId: string, newId: string): void {
        if (oldId === newId) return;
        const current = untrack(() => this.ids);
        if (!current.has(oldId)) return;
        const next = new Set(current);
        next.delete(oldId);
        next.add(newId);
        this.ids = next;
    }

    prune(validIds: Iterable<string>): void {
        const current = untrack(() => this.ids);
        if (current.size === 0) return;
        const allowed = validIds instanceof Set ? validIds : new Set(validIds);
        let changed = false;
        const next = new Set<string>();
        for (const id of current) {
            if (allowed.has(id)) {
                next.add(id);
            } else {
                changed = true;
            }
        }
        if (changed) {
            this.ids = next;
        }
    }

    clear(): void {
        if (untrack(() => this.ids).size > 0) {
            this.ids = new Set();
        }
    }
}
