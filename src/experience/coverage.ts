/**
 * 时间线覆盖算法（规格 §7）。
 *
 *   按层级从高到低枚举摘要；
 *   只要有一条区间不在已覆盖集合 S 里，就注入并把它的全部区间并入 S；
 *   原文区取 S 的补集。
 */

import type { HistoryMessage } from "../data-shape/message.ts";
import type { SummaryEntry } from "../data-shape/summary.ts";
import type { TimeRange } from "../data-shape/time.ts";
import { isRangeCovered, isTimeCovered, mergeRanges, toEpochSeconds } from "../data-shape/time.ts";

export interface CoverageInput {
  summaries: SummaryEntry[];
  history: HistoryMessage[];
}

export interface CoverageResult {
  /** 已覆盖区间集合 S（合并后的不相交集合）。 */
  covered: TimeRange[];
  /** 实际注入的摘要：覆盖集合的极大元，按时间升序。 */
  injected: SummaryEntry[];
  /** 原文区：S 的补集。 */
  recent: HistoryMessage[];
}

function entryFirstStart(entry: SummaryEntry): string {
  const first = entry.sourceTime[0];
  if (!first) return entry.summaryTime;
  return first[0];
}

function compareByTime(left: SummaryEntry, right: SummaryEntry): number {
  return toEpochSeconds(entryFirstStart(left)) - toEpochSeconds(entryFirstStart(right));
}

/** 先按层级从高到低，同层内按来源起点升序，保证结果确定。 */
function compareForInjection(left: SummaryEntry, right: SummaryEntry): number {
  if (left.level !== right.level) return right.level - left.level;
  return compareByTime(left, right);
}

export function computeCoverage(input: CoverageInput): CoverageResult {
  const candidates = [...input.summaries].sort(compareForInjection);
  let covered: TimeRange[] = [];
  const injected: SummaryEntry[] = [];
  for (const entry of candidates) {
    const hasUncoveredRange = entry.sourceTime.some((range) => !isRangeCovered(covered, range));
    if (!hasUncoveredRange) continue;
    injected.push(entry);
    covered = mergeRanges([...covered, ...entry.sourceTime]);
  }
  const recent = input.history.filter((message) => !isTimeCovered(covered, message.time));
  return { covered, injected: injected.sort(compareByTime), recent };
}
