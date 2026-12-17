/**
 * 卡死看门狗：只处理一种确定的坏状态——历史末尾停在 assistant.toolCalls，
 * 但对应的 tool 结果没有回来，角色自己已经不会再继续。
 *
 * 不碰“跑得慢”或“还没汇报”：正在跑的角色由 host 的 running 锁排除；
 * 审批/提问挂起时也会呈现 toolCalls 无结果的形状，调用方必须先把它们排除，
 * 否则会把“等用户批准”误判成卡死。
 */

import type { HistoryMessage, HistoryToolCall } from "../data-shape/message.ts";
import type { AppendRequest } from "../experience/history-store.ts";

export const WATCHDOG_TOOL_RESULT =
  "[watchdog] 上一次工具调用没有返回结果（可能是进程重启或回合中断）。"
  + "请不要假设它已经成功；需要的话重新执行，或换一种方式继续。";

export const WATCHDOG_NUDGE =
  "[watchdog] 你上一轮停在工具调用上，结果没有返回。"
  + "缺失结果已按失败补记；请继续未完成的工作，或明确说明卡在哪里。";

export interface DanglingToolCalls {
  /** 发起这批 toolCalls 的 assistant 消息下标。 */
  assistantIndex: number;
  /** 没有对应 tool 结果的调用。 */
  calls: HistoryToolCall[];
}

export interface WatchdogReport {
  character: string;
  /** 补记了哪些工具结果。 */
  calls: string[];
  at: string;
  error?: string;
}

/**
 * 找末尾悬空的工具调用。
 *
 * 只在“assistant.toolCalls 之后全是 tool 结果”时判定，避免把新用户消息
 * 之后的历史误插成非法顺序；后面出现过 assistant/user/system_trigger 就不碰。
 */
export function findDanglingToolCalls(history: HistoryMessage[]): DanglingToolCalls | null {
  let assistantIndex = -1;
  for (let index = 0; index < history.length; index += 1) {
    const message = history[index];
    if (message.role === "assistant" && (message.toolCalls?.length ?? 0) > 0) assistantIndex = index;
  }
  if (assistantIndex === -1) return null;

  const trailing = history.slice(assistantIndex + 1);
  if (trailing.some((message) => message.role !== "tool")) return null;

  const answered = new Set(
    trailing
      .filter((message) => message.role === "tool" && typeof message.toolCallId === "string")
      .map((message) => message.toolCallId as string),
  );
  const calls = (history[assistantIndex].toolCalls ?? []).filter((call) => !answered.has(call.id));
  return calls.length > 0 ? { assistantIndex, calls } : null;
}

/**
 * 生成修复消息：先补每条缺失调用的 tool 结果，再放一条隐藏 user 提示。
 * 顺序不能反：tool 结果必须紧跟 assistant.toolCalls 的尾部，user 放在最后。
 */
export function buildWatchdogMessages(dangling: DanglingToolCalls, time: string): AppendRequest[] {
  const messages: AppendRequest[] = dangling.calls.map((call) => ({
    role: "tool" as const,
    text: WATCHDOG_TOOL_RESULT,
    time,
    toolCallId: call.id,
    toolName: call.name,
  }));
  messages.push({
    role: "user",
    text: WATCHDOG_NUDGE,
    time,
    hidden: true,
  });
  return messages;
}
