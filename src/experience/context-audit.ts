/**
 * 上下文审计：把"文档"和"真实请求"放在同一把尺子上比较。
 *
 * 前提是不变量成立（文档 = 上下文）。一旦成立，下面三件事就能自动回答：
 *   1. 磁盘上的 experience.md 和上次真实请求是不是同一份？
 *   2. 两次请求之间哪一块变了？
 *   3. 缓存命中符合预期吗（缓存按前缀命中，所以看的是"公共前缀块数"）？
 *
 * 这里只做纯计算，读文件/打印在 demo 脚本与 HTTP 接口里。
 */

import type { IPUMessage } from "../ipu/ipu.ts";
import type { ContextDigest } from "./context-frame.ts";
import type { ContextToolProjection } from "./context-frame.ts";
import { digestMessages, messagesFromMarkdown } from "./context-frame.ts";

/** 经验文档（四块 markdown）→ 与请求同格式的指纹；结构坏了会抛错。 */
export function digestFromMarkdown(markdown: string, projection: ContextToolProjection = "field"): ContextDigest {
  const rendered = messagesFromMarkdown(markdown, projection);
  return digestMessages(rendered.messages, {
    tools: rendered.tools,
    ...(rendered.projectedCharacters > 0 ? { projectedCharacters: rendered.projectedCharacters } : {}),
  });
}

/** 两份指纹的公共前缀块数：缓存只复用前缀，所以这个数字比"有几块相同"更有意义。 */
export function commonPrefixBlocks(left: ContextDigest, right: ContextDigest): number {
  const length = Math.min(left.blocks.length, right.blocks.length);
  let index = 0;
  while (index < length && left.blocks[index].hash === right.blocks[index].hash) index += 1;
  return index;
}

function changedIndexes(left: ContextDigest, right: ContextDigest): number[] {
  const length = Math.max(left.blocks.length, right.blocks.length);
  const changed: number[] = [];
  for (let index = 0; index < length; index += 1) {
    if (left.blocks[index]?.hash !== right.blocks[index]?.hash) changed.push(index);
  }
  return changed;
}

export interface DocumentComparison {
  /** 文档与请求逐块一致（没有本轮过程消息、也没有人改过文档）。 */
  same: boolean;
  /** 一致的块数（从 0 开始连续）。 */
  matchedBlocks: number;
  /** 请求比文档多出的消息数：本轮工具调用/结果。 */
  extraMessages: number;
  /** 文档比请求多出的块数：文档被改过，或请求数据是旧的。 */
  staleBlocks: number;
  /** 工具定义是否一致（tools 在提示词最前面，它变了缓存就整段失效）。 */
  toolsEqual: boolean;
  changedBlocks: number[];
  explanation: string;
}

/**
 * 磁盘文档 vs 一次真实请求。
 *
 * 正常情况：文档四块与请求前四块一致；有工具轮时请求多出若干条过程消息。
 */
export function compareDocumentToRequest(documentDigest: ContextDigest, requestDigest: ContextDigest): DocumentComparison {
  const matchedBlocks = commonPrefixBlocks(documentDigest, requestDigest);
  const documentBlocks = documentDigest.blocks.length;
  const requestBlocks = requestDigest.blocks.length;
  const extraMessages = Math.max(0, requestBlocks - documentBlocks);
  const staleBlocks = Math.max(0, documentBlocks - requestBlocks);
  const changedBlocks = changedIndexes(documentDigest, requestDigest);
  const toolsEqual = (documentDigest.toolsHash ?? "") === (requestDigest.toolsHash ?? "");
  const same = changedBlocks.length === 0 && toolsEqual;
  const explanation = same
    ? "文档与请求逐块一致"
    : !toolsEqual
      ? "工具定义变了：块 2 的「定义」与请求的 tools 字段不一致"
    : matchedBlocks === documentBlocks && extraMessages > 0
      ? `文档四块与请求前缀一致，请求多出 ${extraMessages} 条本轮过程消息`
      : [
          matchedBlocks > 0 ? `前 ${matchedBlocks} 块一致` : "第一块就不同",
          ...(staleBlocks > 0 ? [`文档比请求多 ${staleBlocks} 块`] : []),
          ...(extraMessages > 0 ? [`请求比文档多 ${extraMessages} 条`] : []),
          `变化的块：${changedBlocks.join("、")}`,
        ].join("；");
  return { same, matchedBlocks, extraMessages, staleBlocks, toolsEqual, changedBlocks, explanation };
}

export type CacheVerdict = "prefix-stable" | "prefix-partial" | "prefix-broken" | "unknown";

export interface CacheAttribution {
  verdict: CacheVerdict;
  /** 两次请求之间可复用的前缀块数。 */
  prefixBlocks: number;
  /** 可复用前缀的字符数（token 大致按字符比例折算，只用于横向比较）。 */
  stableCharacters: number;
  changedBlocks: number[];
  note: string;
}

/**
 * 缓存归因：缓存按前缀命中，所以只看"公共前缀块数"。
 *
 * `cachedInputTokens` 是供应商回报的真实命中量；把它和 `stableCharacters` 放一起看，
 * 就能判断"命中变少"是内容真的变了，还是别的原因（例如供应商侧缓存过期）。
 */
export function attributeCache(previous: ContextDigest | undefined, current: ContextDigest): CacheAttribution {
  if (!previous) {
    return {
      verdict: "unknown",
      prefixBlocks: 0,
      stableCharacters: 0,
      changedBlocks: [],
      note: "没有上一次请求的指纹，无法归因",
    };
  }
  const prefixBlocks = commonPrefixBlocks(previous, current);
  if ((previous.toolsHash ?? "") !== (current.toolsHash ?? "")) {
    return {
      verdict: "prefix-broken",
      prefixBlocks: 0,
      stableCharacters: 0,
      changedBlocks: changedIndexes(previous, current),
      note: "工具定义变了（tools 位于提示词最前面）：整段缓存都不能复用",
    };
  }
  const stableCharacters = current.blocks.slice(0, prefixBlocks).reduce((sum, block) => sum + block.characters, 0);
  const changedBlocks = changedIndexes(previous, current);
  if (prefixBlocks === current.blocks.length && current.blocks.length === previous.blocks.length) {
    return {
      verdict: "prefix-stable",
      prefixBlocks,
      stableCharacters,
      changedBlocks,
      note: `全部 ${prefixBlocks} 块一致，理论上前缀可整段命中`,
    };
  }
  if (prefixBlocks > 0) {
    const firstChanged = changedBlocks[0];
    return {
      verdict: "prefix-partial",
      prefixBlocks,
      stableCharacters,
      changedBlocks,
      note: `从块 ${firstChanged} 起变化：只有前 ${prefixBlocks} 块（约 ${stableCharacters} 字）可复用`,
    };
  }
  return {
    verdict: "prefix-broken",
    prefixBlocks: 0,
    stableCharacters: 0,
    changedBlocks,
    note: "块 0 就变了：本轮不可能命中缓存",
  };
}

/** 审计脚本用的一行摘要。 */
export function summarizeDigest(digest: ContextDigest): string {
  return digest.blocks
    .map((block) => `块${block.index}:${block.role}/${block.characters}字/${block.hash}`)
    .join("  ");
}

// ---- 精简预算：文档里每段到底占多少 ----

export interface MessageSpan {
  time: string;
  role: string;
  characters: number;
}

export interface SummarySpan {
  id: string;
  /** L1 / L2 / L3 … 或 T（话题摘要）。 */
  kind: string;
  characters: number;
}

export interface DocumentStats {
  /** 真正进上下文的正文字数（不含投影到 tools 字段的工具定义）。 */
  totalCharacters: number;
  /** 磁盘文档全文长度（含工具定义）。 */
  documentCharacters: number;
  /** 被投影到 tools 字段、不在正文里的字数。 */
  projectedCharacters: number;
  blocks: Array<{ index: number; role: IPUMessage["role"]; characters: number; share: number }>;
  recent: { count: number; characters: number; messages: MessageSpan[] };
  summaries: { count: number; characters: number; entries: SummarySpan[] };
}

function sectionBetween(text: string, header: string, nextHeader?: string): string {
  const start = text.indexOf(header);
  if (start === -1) return "";
  const from = start + header.length;
  const end = nextHeader ? text.indexOf(nextHeader, from) : -1;
  return text.slice(from, end === -1 ? text.length : end);
}

/** 把渲染好的经验文档拆成"可做减法的段"：每块占比、每条原文、每条摘要的体积。 */
export function parseDocumentStats(markdown: string, projection: ContextToolProjection = "field"): DocumentStats {
  const rendered = messagesFromMarkdown(markdown, projection);
  const messages = rendered.messages;
  const digest = digestMessages(messages, {
    tools: rendered.tools,
    ...(rendered.projectedCharacters > 0 ? { projectedCharacters: rendered.projectedCharacters } : {}),
  });
  const totalCharacters = digest.characters;

  const block1 = messages[1]?.content ?? "";
  const recentText = sectionBetween(block1, "## 近期对话原文");
  const summaryText = sectionBetween(block1, "## 摘要", "## 近期对话原文");

  const headings = [...recentText.matchAll(/^###\s+\[([^\]]+)\]\s+([^\n]+?)\s*$/gm)];
  const recentMessages: MessageSpan[] = headings.map((match, index) => {
    const bodyStart = (match.index ?? 0) + match[0].length;
    const bodyEnd = index + 1 < headings.length ? headings[index + 1].index ?? recentText.length : recentText.length;
    return {
      time: match[1],
      role: match[2].trim(),
      characters: recentText.slice(bodyStart, bodyEnd).trim().length,
    };
  });

  const summaryEntries: SummarySpan[] = [];
  const fence = /```json\s*([\s\S]*?)```/.exec(summaryText);
  if (fence) {
    try {
      const parsed = JSON.parse(fence[1]) as Array<{ id?: unknown; level?: unknown; topic_label?: unknown; detail?: unknown }>;
      for (const entry of Array.isArray(parsed) ? parsed : []) {
        const id = typeof entry.id === "string" ? entry.id : "";
        const kind = typeof entry.topic_label === "string" && entry.topic_label.length > 0
          ? "T"
          : typeof entry.level === "number" ? `L${entry.level}` : "?";
        summaryEntries.push({ id, kind, characters: typeof entry.detail === "string" ? entry.detail.length : 0 });
      }
    } catch {
      // 摘要 JSON 坏了就只统计块体积，不假装有数据。
    }
  }

  return {
    totalCharacters,
    documentCharacters: markdown.length,
    projectedCharacters: rendered.projectedCharacters,
    blocks: digest.blocks.map((block) => ({
      index: block.index,
      role: block.role,
      characters: block.characters,
      share: totalCharacters > 0 ? block.characters / totalCharacters : 0,
    })),
    recent: {
      count: recentMessages.length,
      characters: recentMessages.reduce((sum, message) => sum + message.characters, 0),
      messages: recentMessages,
    },
    summaries: {
      count: summaryEntries.length,
      characters: summaryEntries.reduce((sum, entry) => sum + entry.characters, 0),
      entries: summaryEntries,
    },
  };
}
