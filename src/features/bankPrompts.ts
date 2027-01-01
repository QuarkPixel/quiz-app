import type { IconComponent } from "@/quiz/types/types";
import { formatBankFile } from "@/lib/bankFile";
import type { BankMode, ExamQuestion, MemoryQuestion, Question } from "@/types";
import { BANK_MODE_META } from "./bankModeMeta";

/**
 * 各题库模式「给 LLM 的生成题库 Prompt」。
 *
 * 模板文件统一放在 `assets/prompts/` 下，按模式一一对应：
 *
 * - `quiz.md`   → `mode: "quiz"`   带 type / options / answer 的刷题题库
 * - `memory.md` → `mode: "memory"` 只有 id / question / answer 的记忆卡片
 * - `exam.md`   → `mode: "exam"`   客观题 + 主观题、答案与分值均可选的考试试卷
 *
 * Prompt 文本仅在用户点击「复制 Prompt」时才用到，走动态 `import(?raw)` 懒加载，
 * 避免把长段 Markdown 模板塞进首屏主包。
 */
const BANK_PROMPT_LOADERS: Record<
  BankMode,
  () => Promise<{ default: string }>
> = {
  quiz: () => import("/assets/prompts/quiz.md?raw"),
  memory: () => import("/assets/prompts/memory.md?raw"),
  exam: () => import("/assets/prompts/exam.md?raw"),
};

/** 各题库模式「让 AI 修改已有题库」的 Prompt 模板（同样懒加载）。 */
const BANK_EDIT_PROMPT_LOADERS: Record<
  BankMode,
  () => Promise<{ default: string }>
> = {
  quiz: () => import("/assets/prompts/quiz-edit.md?raw"),
  memory: () => import("/assets/prompts/memory-edit.md?raw"),
  exam: () => import("/assets/prompts/exam-edit.md?raw"),
};

export async function loadBankPrompt(mode: BankMode): Promise<string> {
  const module = await BANK_PROMPT_LOADERS[mode]();
  return module.default;
}

export async function loadBankEditPrompt(mode: BankMode): Promise<string> {
  const module = await BANK_EDIT_PROMPT_LOADERS[mode]();
  return module.default;
}

/**
 * 生成「复制当前题库给 AI 修改」的剪贴板文本（不含 `state` 进度串）。
 * `includePrompt: true` 时在 JSON 前附带该模式的字段与进度保留说明。
 */
export async function buildBankEditClipboardText(params: {
  mode: BankMode;
  title: string;
  questions: Question[] | MemoryQuestion[] | ExamQuestion[];
  includePrompt: boolean;
}): Promise<string> {
  const json = formatBankFile({
    mode: params.mode,
    title: params.title,
    questions: params.questions,
  });
  if (!params.includePrompt) return json;
  const prompt = (await loadBankEditPrompt(params.mode)).trimEnd();
  return `${prompt}\n\n\`\`\`json\n${json}\n\`\`\`\n\n我的修改需求：\n`;
}

/** 「复制 Prompt」菜单/提示里用的元信息，按模式一一对应。 */
export interface BankPromptMeta {
  /** 菜单项文案，例如「生成刷题题库」 */
  label: string;
  /** 复制成功后的说明 */
  description: string;
  icon: IconComponent;
}

export const BANK_PROMPT_META: Record<BankMode, BankPromptMeta> = {
  quiz: {
    label: "生成刷题题库",
    description: "判断题 / 单选题 / 多选题 / 填空题",
    // 图标与侧边栏题库列表共用同一份选择（bankModeMeta.ts）
    icon: BANK_MODE_META.quiz.icon,
  },
  memory: {
    label: "生成记忆题库",
    description: "题目 + 答案的记忆卡片",
    icon: BANK_MODE_META.memory.icon,
  },
  exam: {
    label: "生成考试试卷",
    description: "客观题 + 主观题，答案与分值可选",
    icon: BANK_MODE_META.exam.icon,
  },
};

/** 按 `BankMode` 的声明顺序列出各模式的 prompt 元信息。 */
export const BANK_PROMPT_MODES: BankMode[] = ["quiz", "memory", "exam"];
