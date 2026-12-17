/**
 * 压缩台账：记录"哪一段原文被哪条摘要覆盖了"。
 *
 * 对齐参考实现的 `summaries/compression_log.json`：
 * `{ id, source, l1_id, abs_from, abs_to, compressed_at }`，
 * 索引是历史消息的下标（0 起）。
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";

export interface CompressionRecord {
  id: string;
  /** 来源：哪条路径压的。 */
  source: "archive_recent_talk" | "summarize_conversation" | "auto_summarize";
  l1_id: string;
  abs_from: number;
  abs_to: number;
  compressed_at: string;
}

const FILE_NAME = "compression_log.json";

export function readCompressionLog(summariesDirectory: string): CompressionRecord[] {
  const path = join(summariesDirectory, FILE_NAME);
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as CompressionRecord[]) : [];
  } catch {
    return [];
  }
}

export function appendCompressionLog(summariesDirectory: string, record: CompressionRecord): CompressionRecord[] {
  const records = readCompressionLog(summariesDirectory);
  records.push(record);
  writeFileAtomically(join(summariesDirectory, FILE_NAME), `${JSON.stringify(records, null, 2)}\n`);
  return records;
}

/** 回滚摘要时同步删掉它对应的台账；返回删除条数。 */
export function removeCompressionLog(summariesDirectory: string, l1Id: string): number {
  const records = readCompressionLog(summariesDirectory);
  const kept = records.filter((record) => record.l1_id !== l1Id);
  if (kept.length === records.length) return 0;
  writeFileAtomically(join(summariesDirectory, FILE_NAME), `${JSON.stringify(kept, null, 2)}\n`);
  return records.length - kept.length;
}

/** 生成 `C-YYYYMMDDHHMMSS` 形式的台账 id。 */
export function compressionId(at: string): string {
  return `C-${at.replace(/[-: ]/g, "").slice(0, 14)}`;
}
