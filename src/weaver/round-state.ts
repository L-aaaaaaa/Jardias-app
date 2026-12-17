/**
 * 每轮运行状态：不再使用模块级全局变量，实例由 weave 创建并随结果返回。
 */

export type RoundFinishReason = "stop" | "tool_calls" | "length" | "error" | "aborted";

export interface RoundState {
  readonly startedAt: number;
  rounds: number;
  finishReason?: RoundFinishReason;
  error?: string;
}

export function createRoundState(): RoundState {
  return { startedAt: Date.now(), rounds: 0 };
}
