/**
 * 题库内容哈希与随机题库 ID。
 *
 * - `generateBankId`：生成 16 位小写十六进制随机 ID（64 bit），作为每个题库的唯一身份。
 *   与题目内容解耦后，既可以在原题库上直接增删改题目，也允许导入内容相同的重复题库。
 * - `hashQuestionsJson`：对 canonical JSON 计算 SHA-1 hex 前 16 字符，保留用于内容校验。
 */
export function generateBankId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hashQuestionsJson(canonicalJson: string): Promise<string> {
  const data = new TextEncoder().encode(canonicalJson);
  const buf = await crypto.subtle.digest("SHA-1", data);
  return [...new Uint8Array(buf)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}
