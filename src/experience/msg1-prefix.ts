/**
 * 块 1（历史）的 append-only 前缀存储。
 *
 * 为什么需要它：块 1 每轮从 `document.recent` 全量重渲染，任何一条老消息的渲染结果
 * 只要变化（时间格式、tool_calls 参数重排、围栏宽度、附件行），整段块 1 就从头失效——
 * 缓存命中率断崖下跌（实测 msg1 20,534 → 167,518 字符）。这里把上一轮实际发出的块 1
 * 存下来，新消息只在末尾追加；只有摘要变化 / 编辑 / rollback / 归档这类真正改变旧内容
 * 的事件才触发全量重建。
 *
 * 水位（watermark）记录"前缀里已经包含了哪些原文"，续接前先比对：
 *   - 摘要指纹必须一致；
 *   - 旧前缀覆盖的消息必须仍是新原文的前缀（只增不减、id 对齐）。
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { writeFileAtomically } from "../common/atomic-write.ts";
import { CHARACTER_RUNTIME_FILES, characterRuntimePathOf } from "../character/character-paths.ts";
import type { Msg1Snapshot, Msg1Watermark } from "../data-shape/experience.ts";
import type { HistoryMessage } from "../data-shape/message.ts";
import type { SummaryEntry } from "../data-shape/summary.ts";
import { toBlockSummary } from "./summary-serialization.ts";

export type { Msg1Snapshot, Msg1Watermark } from "../data-shape/experience.ts";

/** 摘要区规范化指纹：timeline/topics/documents 任一条目变化都会让它变。 */
export function summaryHashOf(entries: SummaryEntry[]): string {
  const canonical = JSON.stringify(entries.map(toBlockSummary));
  return createHash("sha1").update(canonical).digest("hex").slice(0, 16);
}

/** 一块原文 + 摘要区拼出来的水位。 */
export function watermarkOf(
  entries: SummaryEntry[],
  recent: HistoryMessage[],
  reasoningIncluded = false,
): Msg1Watermark {
  return {
    lastMessageId: recent.length > 0 ? recent[recent.length - 1]!.id : -1,
    recentCount: recent.length,
    summaryHash: summaryHashOf(entries),
    reasoningIncluded,
  };
}

/**
 * 能否在旧前缀末尾续接：
 *   - 摘要指纹一致（摘要区没变，头部字节才能复用）；
 *   - 旧前缀覆盖的消息仍是新原文的前缀（只增不减、id 对齐）。
 */
export function canAppend(prev: Msg1Watermark, next: Msg1Watermark, recent: HistoryMessage[]): boolean {
  if (prev.summaryHash !== next.summaryHash) return false;
  if ((prev.reasoningIncluded === true) !== (next.reasoningIncluded === true)) return false;
  if (prev.recentCount > recent.length) return false;
  if (prev.recentCount === 0) return true;
  return recent[prev.recentCount - 1]!.id === prev.lastMessageId;
}

function filePath(characterDirectory: string): string {
  return characterRuntimePathOf(characterDirectory, CHARACTER_RUNTIME_FILES.msg1Prefix);
}

/** 读上一轮的前缀快照；文件缺失/损坏都返回 null（下一轮按全量重建处理）。 */
export function readMsg1Prefix(characterDirectory: string): Msg1Snapshot | null {
  const file = filePath(characterDirectory);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Msg1Snapshot;
    if (!parsed || typeof parsed.prefix !== "string" || !parsed.watermark) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeMsg1Prefix(characterDirectory: string, snapshot: Msg1Snapshot): void {
  writeFileAtomically(filePath(characterDirectory), `${JSON.stringify(snapshot, null, 2)}\n`);
}

/** 让前缀失效（用户编辑历史后调用），下一轮全量重建。 */
export function clearMsg1Prefix(characterDirectory: string): void {
  rmSync(filePath(characterDirectory), { force: true });
}
