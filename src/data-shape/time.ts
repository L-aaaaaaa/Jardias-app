/**
 * 时间区间与时间戳工具。
 *
 * 统一格式：YYYY-MM-DD HH:MM:SS（本地时间）。
 * 区间语义：闭区间 [start, end]（与金字塔验收矩阵一致；规格 §3.2 写半开，待回写）。
 */

/** 二维时间区间：单段为 [起, 止]。 */
export type TimeRange = [string, string];

/** 把时间戳解析成秒级 epoch，解析失败直接报错（不静默降级）。 */
export function toEpochSeconds(time: string): number {
  const parsedTime = Date.parse(time.replace(" ", "T"));
  if (Number.isNaN(parsedTime)) throw new Error(`非法时间戳: ${time}（要求 YYYY-MM-DD HH:MM:SS）`);
  return Math.floor(parsedTime / 1000);
}

function pad(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** 统一时间戳格式：YYYY-MM-DD HH:MM:SS（本地时间）。 */
export function formatDatetime(date: Date): string {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  return `${day} ${clock}`;
}

/** 时间点是否落在闭区间内。 */
export function rangeContainsTime(range: TimeRange, time: string): boolean {
  const point = toEpochSeconds(time);
  return point >= toEpochSeconds(range[0]) && point <= toEpochSeconds(range[1]);
}

/** 合并区间：相邻或重叠即合并，返回按起点升序的不相交集合。 */
export function mergeRanges(ranges: TimeRange[]): TimeRange[] {
  if (ranges.length === 0) return [];
  const sortedRanges = [...ranges].sort((left, right) => toEpochSeconds(left[0]) - toEpochSeconds(right[0]));
  const merged: TimeRange[] = [[sortedRanges[0][0], sortedRanges[0][1]]];
  for (const range of sortedRanges.slice(1)) {
    const tail = merged[merged.length - 1];
    if (toEpochSeconds(range[0]) <= toEpochSeconds(tail[1])) {
      if (toEpochSeconds(range[1]) > toEpochSeconds(tail[1])) tail[1] = range[1];
      continue;
    }
    merged.push([range[0], range[1]]);
  }
  return merged;
}

/** 整段区间是否已被已合并集合完全覆盖。 */
export function isRangeCovered(merged: TimeRange[], range: TimeRange): boolean {
  const start = toEpochSeconds(range[0]);
  const end = toEpochSeconds(range[1]);
  return merged.some((covered) => toEpochSeconds(covered[0]) <= start && toEpochSeconds(covered[1]) >= end);
}

/** 时间点是否已被已合并集合覆盖。 */
export function isTimeCovered(merged: TimeRange[], time: string): boolean {
  const point = toEpochSeconds(time);
  return merged.some((covered) => toEpochSeconds(covered[0]) <= point && toEpochSeconds(covered[1]) >= point);
}
