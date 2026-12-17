/**
 * 消息拼装：上下文只从经验文档来，不直接读层文件或 history。
 * 四条 message 的角色映射集中在这里，便于以后调整。
 */

import { splitMessages } from "./render-experience.ts";

export interface OutgoingMessage {
  role: "system" | "user";
  content: string;
  parts?: import("../ipu/ipu.ts").IPUMessagePart[];
  images?: string[];
  videos?: string[];
  imageDetail?: "low" | "default" | "high";
  imageMaxLongSidePixel?: number;
  videoDetail?: "low" | "default" | "high";
  videoFps?: number;
}

// 块 0 系统提示词 → system；块 1 历史、块 2 临时工具、块 3 状态、块 4 本轮输入 → 依次是 user。
// 状态必须是 history 之后的 user 消息：既保证顺序，也避免第二个 system 消息被部分供应商丢弃。
const BLOCK_ROLES: Array<OutgoingMessage["role"]> = ["system", "user", "user", "user", "user"];

export function assembleMessages(markdown: string): OutgoingMessage[] {
  const blocks = splitMessages(markdown);
  return blocks.map((content, index) => ({ role: BLOCK_ROLES[index], content }));
}
