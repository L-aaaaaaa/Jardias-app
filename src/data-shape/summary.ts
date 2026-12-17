/**
 * 摘要条目形状。层文件与块 1 摘要区共用。
 */

import type { TimeRange } from "./time.ts";

/** 三种金字塔。 */
export type PyramidKind = "history" | "topic" | "document";

export interface SummaryEntry {
  /** 层级：L1 覆盖原文，L2 覆盖 L1，逐层向上。 */
  level: number;
  pyramid: PyramidKind;
  /** 摘要生成时刻。 */
  summaryTime: string;
  /** 来源区间：高层是子层区间的扁平拼接，不是"整体跨度"。 */
  sourceTime: TimeRange[];
  summary: string;
  /** 话题摘要的标签（参考实现的 topic_label）。 */
  topicLabel?: string;
  /** 参考实现的条目 id：L1-YYYYMMDD-HHMMSS / L2-… / T-…。 */
  id?: string;
  /** 覆盖的用户轮次。 */
  userTurns?: number;
  /** 覆盖的消息条数。 */
  messageCount?: number;
  /** 覆盖的消息下标区间 [from, to]。 */
  msgIndices?: [number, number];
  /**
   * 证据链：canonical 摘要每次追加归档时留下的一条增量记录。
   *
   * Canonical 模式下同一个话题标签只有一条 L1，它的 `summary` 是不断重提炼的
   * 总述，`evidence` 则保留每次追加进来的原始摘要，用来回答「这条总述是从哪几段
   * 对话推出来的」。时间线金字塔不使用该字段。
   */
  evidence?: SummaryEvidence[];
}

/** 一条 canonical 摘要的追加证据。 */
export interface SummaryEvidence {
  /** 这次追加的摘要生成时刻（YYYY-MM-DD HH:MM:SS）。 */
  at: string;
  /** 这次追加覆盖的原文区间（不是整条 canonical 的跨度）。 */
  timeRange: TimeRange;
  /** 这次追加部分的摘要正文。 */
  summary: string;
}

