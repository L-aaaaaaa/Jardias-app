/**
 * 时策触发文案：与参考实现一致的字段，让模型能据此补发与改期。
 *
 * 【时策任务触发 HH:MM:SS】
 * 本次行动：…
 * 【本次为第 N 项 时策任务，共M项，本次延迟 Xs，错过 #a未补, #b未补,  剩余 R项】
 */

import type { FireEvent } from "../shice/scheduler.ts";

export function formatScheduleTrigger(event: FireEvent): string {
  const clock = event.now.slice(11, 19);
  const missed =
    event.missed.length > 0
      ? `，错过  ${event.missed.map((index) => `#${index}未补`).join("、")}`
      : "，没有错过的任务";
  return [
    `【时策任务触发 ${clock}】`,
    `本次行动：${event.task.label}`,
    `【本次为第 ${event.index} 项 时策任务，共${event.total}项${missed}，剩余 ${event.remaining}项】`,
  ].join("\n");
}

/** system_trigger 的短格式（参考实现）：延迟、错过数量、剩余。 */
export function formatScheduleSystemTrigger(event: FireEvent): string {
  const parts = [`[时策任务 | 第 ${event.index}/${event.total} 个`];
  if (event.delaySeconds > 0) parts.push(` | 延迟 ${event.delaySeconds}s`);
  if (event.missed.length > 0) {
    parts.push(` | 错过: ${event.missed.map((index) => `#${index}`).join(", ")}（共 ${event.missed.length} 个）`);
  }
  parts.push(` | 剩余 ${event.remaining}]`);
  return `${parts.join("")}\n${event.task.label}`;
}


