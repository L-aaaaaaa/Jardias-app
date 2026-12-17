/**
 * 回忆：按 source_time 从 history 切原文，注入两条工具消息。
 *
 * 契约（回忆能力验收标准 v2）：
 *   - 工具返回消息：timestamp = 当前时间，content 以 [tool_call: recall_topic] 开头；
 *   - 被召回原文消息：timestamp = 原文时间，content 复用"近期对话原文"渲染；
 *   - 多段区间按传入顺序渲染，用 --- 分隔，不按时间合并；
 *   - 只读：不写 history、不动层文件、不触发归档；
 *   - 错误说人话、指向块 1 的 source_time、不暴露 traceback。
 */

import type { Clock } from "../common/clock.ts";
import type { RenderedMessageInput } from "../data-shape/experience.ts";
import type { TimeRange } from "../data-shape/time.ts";
import { toEpochSeconds } from "../data-shape/time.ts";
import type { HistoryStore } from "./history-store.ts";
import { sliceHistoryByRanges } from "./history-slice.ts";
import { renderRecentMessage } from "./render-experience.ts";

export interface RecallInput {
  /** 工具原始参数，来自 LLM，必须校验。 */
  timeRanges: unknown;
}

export interface RecallOutcome {
  ok: boolean;
  /** 注入经验文档的临时消息：成功两条，失败一条。 */
  entries: RenderedMessageInput[];
}

const TIME_FORMAT_HINT = "YYYY-MM-DD HH:MM:SS";

const SOURCE_TIME_HINT = "请从 experience.md 块 1 的摘要里读取 source_time 字段，原样传入。";

function errorEntry(time: string, reason: string): RenderedMessageInput {
  return { role: "tool", text: `[tool_call: recall_topic]\n\n召回失败：${reason}`, time };
}function parseTimeRanges(input: unknown): { ranges: TimeRange[] } | { error: string } {
  if (input === undefined || input === null) return { error: `缺少 time_ranges 参数。${SOURCE_TIME_HINT}` };
  if (!Array.isArray(input) || input.length === 0) return { error: `time_ranges 为空。${SOURCE_TIME_HINT}` };
  const ranges: TimeRange[] = [];
  for (const item of input) {
    if (!Array.isArray(item) || item.length !== 2) return { error: "time_ranges 的每一项都必须是 [start, end] 两元素数组。" };
    const start = item[0];
    const end = item[1];
    if (typeof start !== "string" || typeof end !== "string") return { error: "time_ranges 的时间必须是字符串。" };
    try {
      toEpochSeconds(start);
      toEpochSeconds(end);
    } catch {
      return { error: `时间格式非法：请使用 ${TIME_FORMAT_HINT}。` };
    }
    ranges.push([start, end]);
  }
  return { ranges };
}

export function recallMemory(options: { historyStore: HistoryStore; clock: Clock }, input: RecallInput): RecallOutcome {
  const parsed = parseTimeRanges(input.timeRanges);
  if ("error" in parsed) return { ok: false, entries: [errorEntry(options.clock.now(), parsed.error)] };
  const history = options.historyStore.readAll();
  const { segments } = sliceHistoryByRanges({ history, timeRanges: parsed.ranges });
  if (segments.length === 0) {
    return {
      ok: false,
      entries: [errorEntry(options.clock.now(), `这些区间在历史中没有命中。${SOURCE_TIME_HINT}`)],
    };
  }
  const recalledText = segments
    .map((segment) => segment.map((message) => renderRecentMessage(message)).join("\n\n"))
    .join("\n\n---\n\n");
  const earliest = segments.flat().reduce((left, right) => (toEpochSeconds(right.time) < toEpochSeconds(left.time) ? right : left));
  const total = segments.reduce((sum, segment) => sum + segment.length, 0);
  return {
    ok: true,
    entries: [
      {
        role: "tool",
        text: `[tool_call: recall_topic]\n\n已召回 ${segments.length} 个区间、${total} 条原文。`,
        time: options.clock.now(),
      },
      { role: "tool", text: recalledText, time: earliest.time },
    ],
  };
}
