/**
 * 统一消息片段：新代码写 `parts`，旧代码仍有 content/images/videos。
 *
 * 适配器只读 `partsOf()`，这样"文本/图片/视频/文件"的差异收敛到一处，
 * 不必每个协议各写一套拆分逻辑。
 */

import type { IPUMessage, IPUMessagePart } from "./ipu.ts";

export function partsOf(message: IPUMessage): IPUMessagePart[] {
  if (message.parts && message.parts.length > 0) return message.parts;
  const parts: IPUMessagePart[] = [];
  if (message.content.length > 0) parts.push({ type: "text", text: message.content });
  for (const url of message.images ?? []) {
    parts.push({
      type: "image",
      url,
      ...(message.imageDetail ? { detail: message.imageDetail } : {}),
      ...(message.imageMaxLongSidePixel ? { maxLongSidePixel: message.imageMaxLongSidePixel } : {}),
    });
  }
  for (const url of message.videos ?? []) {
    parts.push({
      type: "video",
      url,
      ...(message.videoDetail ? { detail: message.videoDetail } : {}),
      ...(message.videoFps ? { fps: message.videoFps } : {}),
    });
  }
  return parts;
}

/** 拼回纯文本：搜索、日志、估算 token 用。 */
export function textOfParts(message: IPUMessage): string {
  return partsOf(message)
    .filter((part): part is Extract<IPUMessagePart, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

/** 文件片段在纯文本协议里的占位（不支持上传文件的供应商用）。 */
export function filePlaceholder(part: Extract<IPUMessagePart, { type: "file" }>): string {
  return `[附件：${part.name ?? part.mime ?? "文件"}]`;
}
