/**
 * 块 4（本次用户消息）的唯一渲染入口。
 *
 * 为什么单独抽出来：
 *   - 经验文档要能 1:1 对应模型看到的上下文，块 4 的包装（`# 本次用户消息`、`t_sent`、
 *     围栏、附件/引用附注）就必须是"文档内容"的一部分，而不是渲染后再替换消息；
 *   - 上下文查看器要显示和模型一样的东西，不能再有一套格式。
 *
 * 模型靠 `t_sent` 换算绝对时间（时策），所以这里的时间必须和 `time` 严格对应。
 */

import type { IPUMessagePart } from "../ipu/ipu.ts";
import { selectFence } from "./render-experience.ts";

export interface UserTurnInput {
  text: string;
  /** YYYY-MM-DD HH:MM:SS */
  time: string;
/** 媒体降级、@file/@character 引用等附注：进正文，模型和文档都能看见。 */
  notes?: string[];
}

export function renderUserTurn(input: UserTurnInput): string {
  const epochMilliseconds = Date.parse(input.time.replace(" ", "T"));
  const fence = selectFence(input.text);
  const lines = [
    "# 本次用户消息",
    "",
    `## [${input.time}] user (t_sent=${epochMilliseconds}ms):`,
    "",
    fence + "text",
    input.text,
    fence,
  ];
  for (const note of input.notes ?? []) {
    if (note.trim().length > 0) lines.push("", note);
  }
  return lines.join("\n");
}

export interface UserMediaInput {
  images?: string[];
  imageDetail?: "low" | "default" | "high";
  imageMaxLongSidePixel?: number;
  videos?: string[];
  videoDetail?: "low" | "default" | "high";
  videoFps?: number;
}

/** 块 3 的媒体片段；文本部分由渲染器负责，这里只产出图片/视频。 */
export function buildUserMediaParts(input: UserMediaInput): IPUMessagePart[] {
  const parts: IPUMessagePart[] = [];
  for (const url of input.images ?? []) {
    parts.push({
      type: "image",
      url,
      ...(input.imageDetail ? { detail: input.imageDetail } : {}),
      ...(input.imageMaxLongSidePixel ? { maxLongSidePixel: input.imageMaxLongSidePixel } : {}),
    });
  }
  for (const url of input.videos ?? []) {
    parts.push({
      type: "video",
      url,
      ...(input.videoDetail ? { detail: input.videoDetail } : {}),
      ...(input.videoFps !== undefined ? { fps: input.videoFps } : {}),
    });
  }
  return parts;
}
