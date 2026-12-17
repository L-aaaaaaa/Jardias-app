/**
 * 按时间区间切history。回忆与话题归档共用同一套切片语义：
 * 区间之间不合并、不去重顺序，但同一条原文只出现一次。
 */

import type { HistoryMessage } from "../data-shape/message.ts";
import type { TimeRange } from "../data-shape/time.ts";
import { toEpochSeconds } from "../data-shape/time.ts";

export interface SliceInput {
  history: HistoryMessage[];
  timeRanges: TimeRange[];
}

export interface SliceResult {
  /** 每个区间一段，保持传入顺序；空段不出现。 */
  segments: HistoryMessage[][];
  total: number;
}

function isInRange(time: string, range: TimeRange): boolean {
  const point = toEpochSeconds(time);
  return point >= toEpochSeconds(range[0]) && point <= toEpochSeconds(range[1]);
}

export function sliceHistoryByRanges(input: SliceInput): SliceResult {
  const seenIds = new Set<number>();
  const segments: HistoryMessage[][] = [];
  for (const range of input.timeRanges) {
    const matched = input.history.filter((message) => {
      if (seenIds.has(message.id)) return false;
      if (!isInRange(message.time, range)) return false;
      seenIds.add(message.id);
      return true;
    });
    if (matched.length > 0) segments.push(matched);
  }
  return { segments, total: segments.reduce((sum, segment) => sum + segment.length, 0) };
}
