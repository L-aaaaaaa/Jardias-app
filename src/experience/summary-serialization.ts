/**
 * 摘要条目的持久化形状（snake_case，与规格 §3.2 一致）。
 * 层文件与块 1 摘要区共用同一个映射，避免两套序列化。
 */

import type { PyramidKind, SummaryEntry } from "../data-shape/summary.ts";
import type { TimeRange } from "../data-shape/time.ts";

/** 持久化形状的证据记录：只把 `timeRange` 换成 snake_case。 */
export interface StoredSummaryEvidence {
  at: string;
  time_range: TimeRange;
  summary: string;
}

export interface StoredSummary {
  level: number;
  summary_time: string;
  source_time: TimeRange[];
  summary: string;
  id?: string;
  topic_label?: string;
  user_turns?: number;
  message_count?: number;
  msg_indices?: [number, number];
  evidence?: StoredSummaryEvidence[];
}

export function toStoredSummary(entry: SummaryEntry): StoredSummary {
  return {
    level: entry.level,
    summary_time: entry.summaryTime,
    source_time: entry.sourceTime,
    summary: entry.summary,
    ...(entry.id ? { id: entry.id } : {}),
    ...(entry.topicLabel ? { topic_label: entry.topicLabel } : {}),
    ...(entry.userTurns !== undefined ? { user_turns: entry.userTurns } : {}),
    ...(entry.messageCount !== undefined ? { message_count: entry.messageCount } : {}),
    ...(entry.msgIndices ? { msg_indices: entry.msgIndices } : {}),
    ...(entry.evidence && entry.evidence.length > 0
      ? {
          evidence: entry.evidence.map((item) => ({
            at: item.at,
            time_range: item.timeRange,
            summary: item.summary,
          })),
        }
      : {}),
  };
}

/** 块 1 里给模型看的形状：对齐参考实现的字段名。 */
export function toBlockSummary(entry: SummaryEntry): Record<string, unknown> {
  const first = entry.sourceTime[0];
  const last = entry.sourceTime[entry.sourceTime.length - 1];
  const base: Record<string, unknown> = {
    id: entry.id ?? "",
    ...(entry.topicLabel ? { topic_label: entry.topicLabel } : {}),
    start_time: first?.[0] ?? "",
    end_time: last?.[1] ?? "",
    ...(entry.userTurns !== undefined ? { user_turns: entry.userTurns } : {}),
    ...(entry.messageCount !== undefined ? { message_count: entry.messageCount } : {}),
    detail: entry.summary,
    ...(entry.msgIndices ? { msg_indices: entry.msgIndices } : {}),
    time_ranges: entry.sourceTime,
    ...(entry.pyramid === "topic" && entry.msgIndices
      ? { range_msg_indices: [[entry.msgIndices[0], entry.msgIndices[1]]] }
      : {}),
  };
  return entry.pyramid === "topic" ? base : { ...base, level: entry.level };
}

export function fromStoredSummary(stored: StoredSummary, pyramid: PyramidKind): SummaryEntry {
  return {
    level: stored.level,
    pyramid,
    summaryTime: stored.summary_time,
    sourceTime: stored.source_time,
    summary: stored.summary,
    ...(stored.id ? { id: stored.id } : {}),
    ...(stored.topic_label ? { topicLabel: stored.topic_label } : {}),
    ...(stored.user_turns !== undefined ? { userTurns: stored.user_turns } : {}),
    ...(stored.message_count !== undefined ? { messageCount: stored.message_count } : {}),
    ...(stored.msg_indices ? { msgIndices: stored.msg_indices } : {}),
    ...(Array.isArray(stored.evidence) && stored.evidence.length > 0
      ? {
          evidence: stored.evidence.map((item) => ({
            at: item.at,
            timeRange: item.time_range,
            summary: item.summary,
          })),
        }
      : {}),
  };
}



