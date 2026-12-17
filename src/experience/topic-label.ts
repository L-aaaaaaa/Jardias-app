/**
 * 话题标签校验（规格 §9）。
 * 标签会成为目录名，因此非法字符必须报错，不允许悄悄改名后继续。
 */

const ILLEGAL_IN_NAME = /[/\\:*?"<>|]/;
const WHITESPACE = /\s/;
const MAX_LABEL_LENGTH = 64;

export type LabelResult = { label: string } | { error: string };

export function validateTopicLabel(input: unknown): LabelResult {
  if (typeof input !== "string") return { error: "话题标签必须是字符串。" };
  const trimmed = input.trim();
  if (trimmed.length === 0) return { error: "话题标签不能为空。" };
  if (trimmed.includes("\n") || trimmed.includes("\r")) return { error: "话题标签不能包含换行符。" };
  const normalized = trimmed.replace(/\s/g, "_");
  if (ILLEGAL_IN_NAME.test(normalized)) return { error: `话题标签不能包含这些字符: / \\ : * ? " < > |` };
  if (normalized.startsWith(".") || normalized.endsWith(".")) return { error: "话题标签不能以 . 开头或结尾。" };
  if (normalized.length > MAX_LABEL_LENGTH) return { error: `话题标签长度不能超过 ${MAX_LABEL_LENGTH} 个字符。` };
  if (WHITESPACE.test(normalized)) return { error: "话题标签含无法处理的空白字符。" };
  return { label: normalized };
}
