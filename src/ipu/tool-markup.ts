/**
 * 模型原生工具调用标记的识别与清理。
 *
 * 提示词协议只认 ```tool 代码块；但真实模型偶尔会吐自家引擎的标记
 * （例如 DeepSeek 的 <｜｜DSML｜｜...>），那些既不会被识别，也会污染对话。
 */

const FOREIGN_TOOL_MARKERS = /<｜｜DSML｜｜|<\|[^|]*\|>|<function_call|<\/function_calls>|<tool_call>/i;

export function looksLikeForeignToolCall(text: string): boolean {
  return FOREIGN_TOOL_MARKERS.test(text);
}

/** 最终回答里还残留这种标记时清掉，别让它进历史。 */
export function stripForeignToolMarkup(text: string): string {
  if (!looksLikeForeignToolCall(text)) return text;
  const cleaned = text
    .split(/\r?\n/)
    .filter((line) => !FOREIGN_TOOL_MARKERS.test(line))
    .join("\n")
    .trim();
  return cleaned.length > 0 ? cleaned : "（模型输出了无法识别的工具调用格式，已忽略）";
}
