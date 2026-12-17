/**
 * 用量统计：每个角色累计的上下文规模与智点消耗。
 *
 * 智点（ICP）按字符数估算：中文约 1 字 1 点，ASCII 约 4 字符 1 点。
 * 这是估算，不是账单——真要计费得用供应商返回的 usage，接口已经预留位置。
 */

import { existsSync, readFileSync } from "node:fs";
import { writeFileAtomically } from "../common/atomic-write.ts";
import { CHARACTER_RUNTIME_FILES, characterRuntimePathOf } from "../character/character-paths.ts";

export interface UsageRecord {
  turns: number;
  promptCharacters: number;
  replyCharacters: number;
  icp: number;
}

const FILE_NAME = CHARACTER_RUNTIME_FILES.usage;

export function estimateIcp(text: string): number {
  let wide = 0;
  let narrow = 0;
  for (const character of text) {
    if (character.charCodeAt(0) > 0x2e80) wide += 1;
    else narrow += 1;
  }
  return wide + Math.ceil(narrow / 4);
}

export function readUsage(characterDirectory: string): UsageRecord {
  const path = characterRuntimePathOf(characterDirectory, FILE_NAME);
  if (!existsSync(path)) return { turns: 0, promptCharacters: 0, replyCharacters: 0, icp: 0 };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    return {
      turns: typeof parsed.turns === "number" ? parsed.turns : 0,
      promptCharacters: typeof parsed.promptCharacters === "number" ? parsed.promptCharacters : 0,
      replyCharacters: typeof parsed.replyCharacters === "number" ? parsed.replyCharacters : 0,
      icp: typeof parsed.icp === "number" ? parsed.icp : 0,
    };
  } catch {
    return { turns: 0, promptCharacters: 0, replyCharacters: 0, icp: 0 };
  }
}

export interface TurnUsage {
  inputIcp: number;
  reasoningIcp: number;
  answerIcp: number;
  totalIcp: number;
  cachedInputIcp?: number;
  /** 供应商货币计价的估算费用；只有配置了 pricing 的模型才有。 */
  costUsd?: number;
}

/** 一轮的分项智点：输入、思考、回答。 */
export function estimateTurnUsage(promptText: string, reasoningText: string, replyText: string): TurnUsage {
  const inputIcp = estimateIcp(promptText);
  const reasoningIcp = estimateIcp(reasoningText);
  const answerIcp = estimateIcp(replyText);
  return { inputIcp, reasoningIcp, answerIcp, totalIcp: inputIcp + reasoningIcp + answerIcp };
}

/**
 * 真实 token → 智点。没有供应商价格表之前按 1 token = 1 智点记账；
 * 缓存命中单独留字段，后续按模型价格折算。
 */
export function usageFromTokens(
  tokens: { inputTokens: number; outputTokens: number; cachedInputTokens?: number; reasoningTokens?: number },
  reasoningText = "",
  pricing?: {
    inputPerMillion?: number;
    cachedInputPerMillion?: number;
    outputPerMillion?: number;
    currency?: string;
  },
): TurnUsage {
  const inputPrice = pricing?.inputPerMillion;
  const outputRatio = inputPrice && inputPrice > 0 && pricing?.outputPerMillion
    ? pricing.outputPerMillion / inputPrice
    : 1;
  const cachedRatio = inputPrice && inputPrice > 0 && pricing?.cachedInputPerMillion !== undefined
    ? pricing.cachedInputPerMillion / inputPrice
    : 1;
  const cachedTokens = tokens.cachedInputTokens ?? 0;
  const uncachedTokens = Math.max(0, tokens.inputTokens - cachedTokens);
  const cachedInputIcp = Math.round(cachedTokens * cachedRatio);
  const inputIcp = uncachedTokens + cachedInputIcp;
  const reasoningIcp = Math.round((tokens.reasoningTokens ?? 0) * outputRatio) || estimateIcp(reasoningText);
  const answerIcp = Math.max(0, Math.round(tokens.outputTokens * outputRatio) - reasoningIcp);
  return {
    inputIcp,
    reasoningIcp,
    answerIcp,
    totalIcp: inputIcp + Math.round(tokens.outputTokens * outputRatio),
    ...(cachedInputIcp > 0 ? { cachedInputIcp } : {}),
    ...(pricing?.inputPerMillion !== undefined && pricing.currency === "USD"
      ? {
          costUsd:
            (uncachedTokens / 1_000_000) * pricing.inputPerMillion +
            (cachedTokens / 1_000_000) * (pricing.cachedInputPerMillion ?? pricing.inputPerMillion) +
            (tokens.outputTokens / 1_000_000) * (pricing.outputPerMillion ?? 0),
        }
      : {}),
  };
}

export function addUsage(characterDirectory: string, promptText: string, replyText: string): UsageRecord {
  const current = readUsage(characterDirectory);
  const next: UsageRecord = {
    turns: current.turns + 1,
    promptCharacters: current.promptCharacters + promptText.length,
    replyCharacters: current.replyCharacters + replyText.length,
    icp: current.icp + estimateIcp(promptText) + estimateIcp(replyText),
  };
  writeFileAtomically(characterRuntimePathOf(characterDirectory, FILE_NAME), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}
