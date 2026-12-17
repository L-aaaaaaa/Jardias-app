/**
 * 子代理：独立上下文跑一轮工具调用，只把最终结果交回父角色。
 *
 * 不写父历史、不共享消息；并发有上限，防止一次铺开太多模型调用。
 */

import type { IPU } from "../ipu/ipu.ts";
import type { ToolDefinition, ToolResult, ToolSummary } from "./registry.ts";
import type { ToolLoopEvent } from "../weaver/tool-loop.ts";
import { runToolLoop } from "../weaver/tool-loop.ts";
import { createScratchFrame } from "../experience/context-frame.ts";

export interface SubagentToolOptions {
  ipu: IPU;
  listTools(characterName: string): ToolSummary[];
  invoke(
    characterName: string,
    toolName: string,
    args: Record<string, unknown>,
    emit?: (event: ToolLoopEvent) => void,
    signal?: AbortSignal,
    callId?: string,
  ): Promise<ToolResult>;
  maxConcurrent?: number;
  maxToolCalls?: number;
}

let active = 0;

export function createSubagentTools(options: SubagentToolOptions): ToolDefinition[] {
  const maxConcurrent = options.maxConcurrent ?? 3;
  const maxToolCalls = options.maxToolCalls ?? 8;

  async function runOne(
    characterName: string,
    task: string,
    allow: string[] | undefined,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; text: string }> {
    if (active >= maxConcurrent) {
      return { ok: false, text: `子代理并发已达上限 ${maxConcurrent}，稍后再试。` };
    }
    active += 1;
    try {
      const tools = options.listTools(characterName).filter((tool) => !allow || allow.includes(tool.name));
      // 子代理是独立上下文，但同样走经验文档渲染器：能发出去的消息只有一个出口。
      const frame = createScratchFrame({
        systemPrompt: "你是子代理。只完成交给你的任务，工具结果自己消化，最终只回一段结果，不要复述过程。",
        userText: task,
        tools: tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters as unknown as Record<string, unknown>,
        })),
      });
      const result = await runToolLoop(
        {
          ipu: options.ipu,
          invoker: {
            list: () => tools,
            invoke: (name, args, emit, toolSignal, callId) =>
              options.invoke(characterName, name, args, emit, toolSignal, callId),
          },
          maxToolCalls,
          ...(signal ? { signal } : {}),
          onEvent: (event: ToolLoopEvent) => void event,
        },
        { frame },
      );
      return { ok: true, text: result.finalText };
    } catch (error) {
      return { ok: false, text: `子代理失败：${error instanceof Error ? error.message : String(error)}` };
    } finally {
      active -= 1;
    }
  }

  const spawn: ToolDefinition = {
    name: "spawn_subagent",
    description: [
      "开子代理跑独立任务：每个子代理有自己的上下文与工具白名单，只把最终结果交回来。",
      "适合把搜索/多文件阅读这类上下文很脏的活隔离出去；失败会回传错误。",
      "传 1 个任务就是单跑，传 2–4 个就并行跑，结果按顺序拼接。",
    ].join("\n"),
    parameters: {
      task: { type: "string", description: "单个任务（与 tasks 二选一）" },
      tasks: { type: "array", description: "任务字符串数组（1–4 个；与 task 二选一）" },
      tools: { type: "array", description: "允许子代理使用的工具名列表；不传=全部" },
    },
    async invoke(context, args) {
      const single = typeof args.task === "string" ? args.task.trim() : "";
      const many = Array.isArray(args.tasks)
        ? args.tasks.map((item) => String(item)).filter((item) => item.trim().length > 0)
        : [];
      const tasks = many.length > 0 ? many : single.length > 0 ? [single] : [];
      if (tasks.length === 0) return { ok: false, text: "需要 task 或 tasks 至少一个。" };
      if (tasks.length > 4) return { ok: false, text: "一次最多 4 个子代理。" };
      const allow = Array.isArray(args.tools) ? args.tools.map((item) => String(item)) : undefined;
      const results = await Promise.all(tasks.map((task) => runOne(context.characterName, task, allow, context.signal)));
      if (results.length === 1) return results[0]!;
      const lines = results.map((result, index) => `## 子代理 ${index + 1}\n${result.text}`);
      return { ok: results.every((result) => result.ok), text: lines.join("\n\n") };
    },
  };

  return [spawn];
}
