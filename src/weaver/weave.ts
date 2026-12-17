/**
 * 思绪编织（Weaver）的稳定入口。
 *
 * 当前阶段只做转发，行为与直接调用 runToolLoop 完全一致；
 * 后续 round state、事件顺序、post-exec hook 都在这一层收口，host 不再直接依赖工具循环细节。
 */

import { runToolLoop } from "./tool-loop.ts";
import type { ToolLoopInput, ToolLoopOptions, ToolLoopResult } from "./tool-loop.ts";
import { createRoundState, type RoundState } from "./round-state.ts";

export type { ToolLoopInput, ToolLoopOptions, ToolLoopResult };

export interface WeaveResult extends ToolLoopResult {
  state: RoundState;
}

export async function weave(
  options: ToolLoopOptions,
  input: ToolLoopInput,
): Promise<WeaveResult> {
  const state = createRoundState();
  const originalOnEvent = options.onEvent;
  const onEvent: ToolLoopOptions["onEvent"] = (event) => {
    originalOnEvent?.(event);
    if (event.kind === "tool/result") options.onToolResult?.(event);
  };
  try {
    const result = await runToolLoop({ ...options, onEvent }, input);
    state.rounds = result.rounds;
    state.finishReason = "stop";
    return { ...result, state };
  } catch (error) {
    state.finishReason = "error";
    state.error = error instanceof Error ? error.message : String(error);
    throw error;
  }
}
