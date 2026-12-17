/**
 * 每次模型调用的原始事件。
 *
 * 与 history.usage 不同：这里是“一次网络请求一条”，不累计、不按回合合并，
 * 供用量图直接使用。工具续调、并行的多次工具结果都通过 turnId 归组。
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { CHARACTER_RUNTIME_FILES, characterRuntimePathOf } from "../character/character-paths.ts";

export interface CallEvent {
  id: string;
  character: string;
  turnId: string;
  at: string;
  kind: "chat" | "tool" | "instinct";
  /** 调用轨道：角色主意识（缺省兼容老数据）或直觉层能力服务。 */
  lane?: "character" | "instinct";
  /** 直觉层的能力名，例如 address-gate / pointer-grounding / step-done。 */
  capability?: string;
  /** 这次调用的业务目的，用于用量分层与审计。 */
  purpose?: string;
  provider?: string;
  model?: string;
  /** 实际生效的模型参数（写进状态块的那些）；用于区分模型/参数变化导致的缓存重算。 */
  modelParams?: {
    temperature?: number;
    topP?: number;
    maxIcp?: number;
    thinkingMode?: string;
    reasoningEffort?: string;
    thinkingEnabled?: boolean;
  };
  /** true 表示该记录按每次请求真实记录的模型（支持回合内切换）；旧记录按回合首轮还原。 */
  modelPerRound?: boolean;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  inputIcp: number;
  cachedInputIcp: number;
  reasoningIcp: number;
  answerIcp: number;
  totalIcp: number;
  costUsd?: number;
  latencyMs: number;
  round: number;
  userText?: string;
  tools?: string[];
  toolCalls?: Array<{ name: string; arguments: string }>;
  toolResults?: Array<{ name: string; text: string }>;
  assistantText?: string;
  /** 本轮请求的上下文指纹：每块 hash + 字符数；和 cachedInputTokens 一起看缓存归因。 */
  contextDigest?: import("./context-frame.ts").ContextDigest;
  requestDigest?: Array<{ role: string; length: number; preview: string; hash: string }>;
}

export function callEventsPath(characterDirectory: string): string {
  return characterRuntimePathOf(characterDirectory, CHARACTER_RUNTIME_FILES.calls);
}

export function appendCallEvent(characterDirectory: string, event: CallEvent): void {
  const path = callEventsPath(characterDirectory);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(event)}\n`, "utf8");
}

export function readCallEvents(characterDirectory: string, limit = 2000): CallEvent[] {
  const path = callEventsPath(characterDirectory);
  if (!existsSync(path)) return [];
  try {
    const lines = readFileSync(path, "utf8").split(/\r?\n/).filter((line) => line.trim().length > 0);
    return lines
      .slice(-Math.max(1, limit))
      .map((line) => JSON.parse(line) as CallEvent)
      .filter((event) => typeof event.inputTokens === "number");
  } catch {
    return [];
  }
}
