import { getContext, setContext } from "svelte";
import type { ExamSession } from "./ExamSession.svelte";

const KEY = Symbol("ExamSession");

/** 在考试模式容器组件里把 session 注入到 svelte context。 */
export function provideExamSession(session: ExamSession): void {
  setContext(KEY, session);
}

/**
 * 在子组件里拿到考试模式 session。
 *
 * 与 `useQuizSession()` / `useMemorySession()` 一样：链式访问 `session.examState.xxx`，
 * 不要 destructure（会切断 `$state` proxy 的响应性）。
 */
export function useExamSession(): ExamSession {
  const session = getContext<ExamSession | undefined>(KEY);
  if (!session) {
    throw new Error(
      "useExamSession() must be called inside a component nested under provideExamSession()",
    );
  }
  return session;
}
