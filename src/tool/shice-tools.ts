/**
 * 时策工具：注册 / 查看 / 取消定时任务。
 *
 * 与参考实现一致：传的是**毫秒 epoch 时间戳数组**与一段要做什么的 `message`，
 * 换算由模型自己做，框架不做时间语义解析。
 */

import type { Scheduler } from "../shice/scheduler.ts";
import { millisecondsToTimestamp } from "../shice/scheduler.ts";
import type { ToolDefinition } from "./registry.ts";

export interface ScheduleToolDeps {
  scheduler: Scheduler;
  /** 当前时间，用来算"首次触发还有多少秒"。 */
  now: () => string;
}

function secondsUntil(timestamp: string, now: string): number {
  const target = Date.parse(timestamp.replace(" ", "T"));
  const current = Date.parse(now.replace(" ", "T"));
  return Math.max(0, Math.round((target - current) / 1000));
}

export function createShiceTools(deps: ScheduleToolDeps): ToolDefinition[] {
  const scheduleAdd: ToolDefinition = {
    name: "shice_schedule_add",
    description: [
      "注册定时任务。当用户要求在未来某个时间执行操作时调用。",
      "",
      "参数：",
      "- `timestamps`: 绝对时间戳列表（毫秒）。一次传入所有时间点，不要拆多次调用。例如「15秒后开始每10秒共3次」→ 传 3 个值 `[t_sent+15000, t_sent+25000, t_sent+35000]`。",
      "- `message`: 触发时要执行的任务内容。",
      "",
      "注意：根据上下文标注的 `t_sent` 自行计算绝对时间戳。",
    ].join("\n"),
    parameters: {
      timestamps: { type: "array", required: true, description: "绝对时间戳数组（毫秒）。" },
      message: { type: "string", required: true, description: "到点要做什么（会原样出现在触发提示里）" },
    },
    async invoke(context, args) {
      const message = typeof args.message === "string" ? args.message.trim() : "";
      if (message.length === 0) return { ok: false, text: "message 不能为空：要写清到点做什么。" };

      const raw = Array.isArray(args.timestamps) ? (args.timestamps as unknown[]) : [];
      const milliseconds = raw.map((item) => Number(item));
      if (milliseconds.length === 0) return { ok: false, text: "timestamps 不能为空。" };
      if (milliseconds.some((value) => !Number.isFinite(value) || value <= 0)) {
        return { ok: false, text: "timestamps 必须全是毫秒 epoch 数字。" };
      }
      const timestamps = milliseconds.map((value) => millisecondsToTimestamp(value)).sort();
      try {
        const task = deps.scheduler.add({ characterName: context.characterName, label: message, timestamps });
        const first = task.timestamps[0];
        const clock = first.slice(11, 19);
        const seconds = secondsUntil(first, deps.now());
        return {
          ok: true,
          text: [`[OK] 已注册 ${task.timestamps.length} 个时间点`, `  首次触发: ${clock}（${seconds}秒后）`, `  job_id: ${task.id}`].join("\n"),
        };
      } catch (error) {
        return { ok: false, text: `注册失败：${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };

  const scheduleList: ToolDefinition = {
    name: "shice_schedule_list",
    description: "查看当前活着的时策任务：共几项、已触发几项、剩余几项。",
    parameters: {},
    async invoke(context) {
      const tasks = deps.scheduler.list(context.characterName);
      if (tasks.length === 0) return { ok: true, text: "没有活着的时策任务。" };
      return {
        ok: true,
        text: tasks
          .map((task) => {
            const remaining = task.timestamps.filter((_, index) => !task.firedIndices.includes(index));
            const next = remaining[0];
            return [
              `job_id: ${task.id}`,
              `  共 ${task.timestamps.length} 项，已触发 ${task.firedIndices.length} 项，剩余 ${remaining.length} 项`,
              `  动作: ${task.label}`,
              ...(next ? [`  下次: ${next.slice(11, 19)}`] : []),
            ].join("\n");
          })
          .join("\n"),
      };
    },
  };

  const scheduleCancel: ToolDefinition = {
    name: "shice_schedule_cancel",
    description: "取消指定的时策任务。\n参数 `job_id`：任务 ID（通过 `shice_schedule_list` 获取）。",
    parameters: {
      job_id: { type: "string", description: "任务 ID（通过 shice_schedule_list 获取）。" },
      id: { type: "string", description: "job_id 的别名" },
    },
    async invoke(_context, args) {
      const id = String(args.job_id ?? args.id ?? "");
      if (id.length === 0) return { ok: false, text: "缺少 id / job_id。" };
      return deps.scheduler.cancel(id) ? { ok: true, text: `[OK] 已取消任务 ${id}` } : { ok: false, text: `没有这个任务：${id}` };
    },
  };

  return [scheduleAdd, scheduleList, scheduleCancel];
}

