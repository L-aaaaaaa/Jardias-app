/**
 * 从渲染产物里取回块 0 的正文。
 *
 * 单独抽出来是因为两处都要用：查看器读系统提示词、经验服务重渲染时保持块 0 不变。
 * 不允许出现第二套"系统提示词"来源。
 */

export function extractSystemPrompt(markdown: string): string {
  // 兼容旧格式的锚点（历史文件不重写，但读取要认）。
  const start = markdown.indexOf("<!--_msg_0_-->") !== -1
    ? markdown.indexOf("<!--_msg_0_-->")
    : markdown.indexOf("<!-- message0 -->");
  const end = markdown.indexOf("<!--_msg_1_-->") !== -1
    ? markdown.indexOf("<!--_msg_1_-->")
    : markdown.indexOf("<!-- message1 -->");
  if (start === -1) return "";
  const block = markdown.slice(start, end === -1 ? markdown.length : end);
  const headingIndex = block.indexOf("# 系统提示词");
  const body = headingIndex === -1 ? block : block.slice(headingIndex + "# 系统提示词".length);
  const text = body.trim();
  if (text.length === 0 || text === "（暂无）") return "";
  return text;
}


