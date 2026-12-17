/**
 * 轨迹：保存最近几轮的原始请求、工具轮和时延，供查看器回放。
 * 只驻留内存，不写角色历史；重启即清空。
 */

import type { IPUMessage } from "../ipu/ipu.ts";
import type { ContextDigest } from "../experience/context-frame.ts";
import type { ToolRoundTranscript } from "../tool/tool-loop.ts";

export interface TurnTiming {
  startedAt: string;
  durationMilliseconds: number;
  firstTokenMilliseconds?: number;
  outputTokensPerSecond?: number;
}

export interface TurnTrace {
  id: string;
  characterName: string;
  at: string;
  userText: string;
  reply: string;
  reasoning: string;
  requestMessages: IPUMessage[];
  toolRounds: ToolRoundTranscript[];
  usage: { inputIcp: number; reasoningIcp: number; answerIcp: number; totalIcp: number };
  tokens?: { inputTokens: number; outputTokens: number; cachedInputTokens?: number; reasoningTokens?: number };
  /** 本轮请求的上下文指纹：轨迹面板可以据此对比"哪一块变了"。 */
  contextDigest?: ContextDigest;
  timing: TurnTiming;
}

export interface TrajectoryStore {
  record(trace: TurnTrace): void;
  list(characterName: string, limit?: number): TurnTrace[];
  latest(characterName: string): TurnTrace | undefined;
}

export function createTrajectoryStore(limit = 20): TrajectoryStore {
  const traces: TurnTrace[] = [];
  return {
    record(trace) {
      traces.push(trace);
      while (traces.length > limit) traces.shift();
    },
    list(characterName, count = 5) {
      return traces
        .filter((trace) => trace.characterName === characterName)
        .slice(-Math.max(1, Math.min(count, limit)))
        .reverse();
    },
    latest(characterName) {
      return [...traces].reverse().find((trace) => trace.characterName === characterName);
    },
  };
}
