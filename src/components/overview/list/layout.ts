import type { Question } from "@/types";
import type {
  FlatHeader,
  FlatItem,
  FlatQuestion,
  QuestionGroup,
  Section,
  SectionLayout,
} from "./types";

/** 吸顶题型分组头的估算高度（border 2 + py-1.5 12 + text-xs 16 = 30px）。 */
export const ESTIMATED_HEADER_HEIGHT = 30;

/** 非首个分组头顶部的段间留白（对应 `OverviewList` 中的 `mt-3` = 12px）。 */
export const SECTION_GAP_PX = 12;

/** 吸顶分组头距视口顶边的偏移（对应 `OverviewList` 中的 `top-1` = 4px）。 */
export const STICKY_HEADER_TOP_PX = 4;

/** 视口上下额外预渲染的缓冲像素。 */
export const BUFFER_PX = 400;

/**
 * 收起态卡片的严格固定高度（像素）：
 * 外层 `pt-2.5`(10) + 卡片 `border`(2) + `py-3.5`(28) + 元数据行 `h-6`(24)
 * + 题干 `mt-2.5`(10) + 单行截断题干 `h-6`(24) = 98px。
 * 运行时可由首张挂载的收起态卡片实测校准，以适配浏览器字号缩放。
 */
export const COLLAPSED_ITEM_HEIGHT = 98;

/** 展开态估算用的题干单行高度（`leading-6` = 24px）与折行参考字数。 */
const EXPANDED_STEM_LINE_HEIGHT = 24;
const EXPANDED_STEM_CHARS_PER_LINE = 44;

/**
 * 估算展开态题目卡片高度（仅在卡片已加入 `expandedIds`、但尚未挂载实测时兜底；
 * 挂载后立即由 ResizeObserver 实时测量接管）。
 */
export function estimateExpandedQuestionHeight(
  question: Question,
  collapsedHeight = COLLAPSED_ITEM_HEIGHT,
): number {
  let stemLines = 0;
  for (const line of (question.question ?? "").split("\n")) {
    stemLines += Math.max(
      1,
      Math.ceil(line.length / EXPANDED_STEM_CHARS_PER_LINE),
    );
  }
  const extraStemPx =
    Math.min(Math.max(0, stemLines - 1), 12) * EXPANDED_STEM_LINE_HEIGHT;

  switch (question.type) {
    case "single":
    case "multiple": {
      const n = question.options?.length ?? 4;
      return collapsedHeight + extraStemPx + 10 + n * 38;
    }
    case "memory":
    case "subjective": {
      const answerLen =
        typeof question.answer === "string" ? question.answer.length : 0;
      const answerLines = Math.max(1, Math.ceil(answerLen / 38));
      return collapsedHeight + extraStemPx + 34 + Math.min(answerLines, 6) * 22;
    }
    case "judgment":
    case "blank":
      return collapsedHeight + extraStemPx + 46;
  }
}

/** 把按题型分组的题目扁平化成 header + questions 序列。 */
export interface BuildFlatItemsOptions {
  /**
   * 是否插入题型头。记忆模式只有一种题型，`false` 时整段没有分组头，
   * `buildSections` 会给出一个 `header: null` 的 section。
   */
  withHeaders?: boolean;
}

export function buildFlatItems(
  grouped: QuestionGroup[],
  { withHeaders = true }: BuildFlatItemsOptions = {},
): FlatItem[] {
  return grouped.flatMap((group) => {
    const questions: FlatQuestion[] = group.items.map((item) => ({
      type: "question",
      id: item.question.id,
      question: item.question,
    }));
    if (!withHeaders) return questions;

    const header: FlatHeader = {
      type: "header",
      id: `header-${group.type}`,
      questionType: group.type,
      count: group.items.length,
    };
    return [header, ...questions];
  });
}

/** 把扁平序列重新按 header 切分成 section。 */
export function buildSections(flatItems: FlatItem[]): Section[] {
  const result: Section[] = [];
  let current: Section | null = null;
  for (const item of flatItems) {
    if (item.type === "header") {
      current = { header: item, questionItems: [] };
      result.push(current);
    } else {
      // 没有分组头时首项就是题目：先开一段 header 为 null 的 section
      if (!current) {
        current = { header: null, questionItems: [] };
        result.push(current);
      }
      current.questionItems.push(item);
    }
  }
  return result;
}

/**
 * 高度解析函数：由控制器注入。
 * - 对分组头：返回实测头高或 `ESTIMATED_HEADER_HEIGHT`；
 * - 对收起态题目：绝大多数直接返回固定 `collapsedHeight`（O(1) 常数）；
 * - 对展开态 / 正在收起过渡中的题目：返回实时测量高度或展开态缓存/估算。
 */
export type ResolveHeight = (id: string, fallback: number) => number;

export interface BuildSectionLayoutsOptions {
  expandedIds?: ReadonlySet<string>;
  collapsedHeight?: number;
}

/** 计算每个 section 的绝对位置与内部题目偏移。 */
export function buildSectionLayouts(
  sections: Section[],
  resolveHeight: ResolveHeight,
  options: BuildSectionLayoutsOptions = {},
): SectionLayout[] {
  const expandedIds = options.expandedIds;
  const hasExpanded = expandedIds !== undefined && expandedIds.size > 0;
  const collapsedHeight = options.collapsedHeight ?? COLLAPSED_ITEM_HEIGHT;

  let y = 0;
  return sections.map((section, sectionIndex) => {
    // 非首段且存在吸顶分组头时，DOM 上有 `mt-3` (12px) 段间留白，必须计入绝对 Y 坐标
    const gapBefore =
      sectionIndex > 0 && section.header !== null ? SECTION_GAP_PX : 0;
    y += gapBefore;

    // 没有分组头 → 高度 0，题目区直接从 section 顶部开始
    const headerHeight = section.header
      ? resolveHeight(section.header.id, ESTIMATED_HEADER_HEIGHT)
      : 0;

    const items = section.questionItems;
    const count = items.length;
    const questionHeights = new Array<number>(count);
    const questionOffsets = new Array<number>(count);
    let offset = 0;
    for (let i = 0; i < count; i++) {
      const q = items[i];
      const fallback =
        hasExpanded && expandedIds.has(q.id)
          ? estimateExpandedQuestionHeight(q.question, collapsedHeight)
          : collapsedHeight;
      const h = resolveHeight(q.id, fallback);
      questionHeights[i] = h;
      questionOffsets[i] = offset;
      offset += h;
    }

    const layout: SectionLayout = {
      ...section,
      y,
      gapBefore,
      headerHeight,
      questionsTotalHeight: offset,
      questionOffsets,
      questionHeights,
    };
    y += headerHeight + offset;
    return layout;
  });
}

/**
 * 计算某个 section 内当前应渲染的题目下标范围（二分查找 O(log N)）。
 * 不在视口（含缓冲）内返回 null。
 */
export function getVisibleRange(
  section: SectionLayout,
  scrollTop: number,
  viewportHeight: number,
): { start: number; end: number } | null {
  const count = section.questionItems.length;
  if (count === 0) return null;

  const qStart = section.y + section.headerHeight;
  const qEnd = qStart + section.questionsTotalHeight;
  const viewStart = scrollTop - BUFFER_PX;
  const viewEnd = scrollTop + viewportHeight + BUFFER_PX;

  if (qEnd <= viewStart || qStart >= viewEnd) {
    return null;
  }

  const relStart = viewStart - qStart;
  const relEnd = viewEnd - qStart;
  const offsets = section.questionOffsets;
  const heights = section.questionHeights;

  // 第一个底部 > relStart 的下标
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid] + heights[mid] > relStart) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  const startIdx = lo;

  // 第一个顶部 >= relEnd 的下标，其前一项即最后一个顶部 < relEnd 的下标
  lo = startIdx;
  hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid] >= relEnd) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  const endIdx = lo - 1;

  if (startIdx > endIdx) return null;
  return { start: startIdx, end: endIdx };
}

export interface FindQuestionTopOptions {
  /** 列表区顶边距统一滚动容器顶部的偏移量（如上方看板 + 工具栏高度）。 */
  listOffsetTop?: number;
  /** 滚动视口顶部固定吸顶条（如筛选工具栏）的高度。 */
  stickyTopInset?: number;
}

/**
 * 某道题在滚动容器中的目标 scrollTop（优先落在吸顶工具栏下方的视口中央；
 * 展开后的高卡片若居中会把顶部挤到吸顶工具栏 / 吸顶分组头之上，则退回顶对齐）。
 */
export function findQuestionTop(
  layouts: SectionLayout[],
  id: string,
  viewportHeight: number,
  options: FindQuestionTopOptions = {},
): number | null {
  const listOffsetTop = options.listOffsetTop ?? 0;
  const stickyTopInset = options.stickyTopInset ?? 0;

  for (const section of layouts) {
    const qIdx = section.questionItems.findIndex((q) => q.id === id);
    if (qIdx === -1) continue;

    const height = section.questionHeights[qIdx];
    const questionY =
      listOffsetTop +
      section.y +
      section.headerHeight +
      section.questionOffsets[qIdx];
    const centered =
      questionY - (viewportHeight + stickyTopInset) / 2 + height / 2;
    const topInset =
      stickyTopInset +
      (section.header ? section.headerHeight + STICKY_HEADER_TOP_PX : 0);
    const maxTopToKeepHeaderVisible = questionY - topInset;
    return Math.min(centered, maxTopToKeepHeaderVisible);
  }
  return null;
}
