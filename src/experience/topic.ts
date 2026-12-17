/**
 * 话题金字塔：归档不删块 1 原文（"归档但还要继续聊"的标准路径）。
 *
 * 与时间线金字塔的差别全部来自策略，不来自分支：
 *   - 存储按话题标签分目录；
 *   - 原文永不被覆盖，因此不参与覆盖集合 S；
 *   - 升级由显式调用触发（manual），不自动。
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Clock } from "../common/clock.ts";
import type { PyramidKind, SummaryEntry } from "../data-shape/summary.ts";
import type { TimeRange } from "../data-shape/time.ts";
import { mergeRanges, toEpochSeconds } from "../data-shape/time.ts";
import type { IPU } from "../ipu/ipu.ts";
import { distillSummary } from "./distill.ts";
import type { LayerStore } from "./layer-store.ts";
import { createLayerStore } from "./layer-store.ts";
import { validateTopicLabel } from "./topic-label.ts";

const PYRAMID: PyramidKind = "topic";
const DIRECTORY_NAME = "话题摘要";

/** 话题摘要里不该出现的“元叙述”：指令、回执、核对过程、id 维护。 */
const META_TOPIC_SENTENCE = /(应含事实|处理约束|当前仅见指令|完成回执|未确认|追加到已有话题|保持原\s*summary|归档区间|evidence|summary\s*id|已改|已验证|核对结果)/i;

/**
 * 话题总述落盘前的确定性清洗：去掉“用户要求/处理约束/回执/核对”这类句子，
 * 只留事实、偏好、结论、未决项。清洗后为空则退回原文，绝不写空摘要。
 */
export function sanitizeTopicSummary(text: string, limit?: number): string {
  let normalized = text
    .replace(/^[^：:\n]{0,60}应含事实[：:]\s*/i, "事实：")
    .trim();
  const sentences = normalized.split(/(?<=[。；;！？!?\n])/);
  const kept = sentences
    .filter((sentence) => sentence.trim().length > 0 && !META_TOPIC_SENTENCE.test(sentence))
    .join("")
    .trim();
  normalized = kept.length > 0 ? kept : normalized;
  if (limit !== undefined && normalized.length > limit) {
    normalized = `${normalized.slice(0, Math.max(0, limit - 1))}…`;
  }
  return normalized;
}

export interface TopicArchiveInput {
  /** 覆盖的用户轮次（可选，来自调用方）。 */
  userTurns?: number;
  /** 覆盖的消息条数与首尾编号（块 1 的 msg_indices / range_msg_indices）。 */
  messageCount?: number;
  msgIndices?: [number, number];
  label: string;
  sourceText: string;
  sourceTime: TimeRange[];
  /** 本次摘要的压缩比（对应工具的 brief / normal / detailed）；不传用金字塔默认策略值。 */
  compressionRatio?: number;
}

export type TopicOutcome = { ok: true; entries: SummaryEntry[] } | { ok: false; error: string };

export interface TopicService {
  labels(): string[];
  summaries(): SummaryEntry[];
  archive(input: TopicArchiveInput): Promise<TopicOutcome>;
  /** 显式升级：话题金字塔不自动升级。 */
  upgrade(label: string): Promise<TopicOutcome>;
}

export interface TopicServiceOptions {
  /** 角色的 summaries 目录。 */
  directory: string;
  ipu: IPU;
  clock: Clock;
  compressionRatio: number;
  levelThreshold: number;
  maxLevel: number;
}

function entryStart(entry: SummaryEntry): number {
  const first = entry.sourceTime[0];
  return toEpochSeconds(first ? first[0] : entry.summaryTime);
}

export function createTopicService(options: TopicServiceOptions): TopicService {
  const rootDirectory = join(options.directory, DIRECTORY_NAME);

  function storeFor(label: string): LayerStore {
    return createLayerStore({ directory: options.directory, pyramid: PYRAMID, topicLabel: label });
  }

  /** 标签来自新的"一条一文件"布局（summaries 下 L 目录里的 T-*.json），旧目录布局也认。 */
  function labels(): string[] {
    const found = new Set<string>();
    for (const name of existsSync(options.directory) ? readdirSync(options.directory) : []) {
      if (!/^L\d+$/.test(name)) continue;
      const directory = join(options.directory, name);
      for (const file of readdirSync(directory)) {
        if (!file.endsWith(".json")) continue;
        try {
          const parsed = JSON.parse(readFileSync(join(directory, file), "utf8")) as { topic_label?: string };
          if (typeof parsed.topic_label === "string") found.add(parsed.topic_label);
        } catch {
          // 坏文件跳过
        }
      }
    }
    if (existsSync(rootDirectory)) {
      for (const entry of readdirSync(rootDirectory, { withFileTypes: true })) {
        if (entry.isDirectory()) found.add(entry.name);
      }
    }
    return [...found];
  }

  function summaries(): SummaryEntry[] {
    const all: SummaryEntry[] = [];
    for (const label of labels()) {
      const store = storeFor(label);
      for (let level = 1; level <= options.maxLevel; level += 1) all.push(...store.read(level));
    }
    return all.sort((left, right) => entryStart(left) - entryStart(right));
  }

  return {
    labels,
    summaries,
    async archive(input) {
      const validated = validateTopicLabel(input.label);
      if ("error" in validated) return { ok: false, error: validated.error };
      if (input.sourceText.trim().length === 0) return { ok: false, error: "归档区间内没有原文，请检查 source_time。" };
      const ratio = input.compressionRatio ?? options.compressionRatio;
      const distilled = await distillSummary(options.ipu, {
        level: 1,
        kind: "topic",
        sourceText: input.sourceText,
        compressionRatio: ratio,
        topicLabel: validated.label,
      });
      const store = storeFor(validated.label);
      // ---- canonical 语义：一个话题标签只有一条 L1 ----
      // 同一 label 再次归档不是"新建第二条"，而是把新内容并进已有的那条：
      // 保留原 id（文件名不变），合并 sourceTime，累加计数，重提炼总述，追加证据。
      // 这是对 layer-store「只追加不删除」不变量的受控例外：只允许同 id 覆盖写，
      // 不允许删除或改名，因此历史 id 仍然稳定可引用。
      const existing = store.read(1)[0];
      const summaryTime = options.clock.now();
      const evidenceEntry = {
        at: summaryTime,
        timeRange: input.sourceTime[0] ?? [summaryTime, summaryTime],
        summary: sanitizeTopicSummary(distilled.summary),
      } as { at: string; timeRange: TimeRange; summary: string };

      if (!existing) {
        const entry: SummaryEntry = {
          level: 1,
          pyramid: PYRAMID,
          summaryTime,
          sourceTime: input.sourceTime,
          summary: sanitizeTopicSummary(distilled.summary),
          topicLabel: validated.label,
          id: `T-${summaryTime.replace(/[-: ]/g, "").slice(0, 15)}`,
          ...(input.userTurns !== undefined ? { userTurns: input.userTurns } : {}),
          ...(input.messageCount !== undefined ? { messageCount: input.messageCount } : {}),
          ...(input.msgIndices ? { msgIndices: input.msgIndices } : {}),
          evidence: [evidenceEntry],
        };
        store.append(entry);
        return { ok: true, entries: [entry] };
      }

      // canonical 总述必须覆盖旧 + 新两段，所以拿「旧总述 + 本次原文」再提炼一次。
      // 提炼失败就直接报错返回，绝不静默写回一条只含新内容的摘要（那等于丢旧信息）。
      let mergedSummary: string;
      try {
        const merged = await distillSummary(options.ipu, {
          level: 1,
          kind: "topic",
          sourceText: [`【已有总述】\n${existing.summary}`, `【本次新增原文】\n${input.sourceText}`].join("\n\n"),
          compressionRatio: ratio,
          topicLabel: validated.label,
        });
        mergedSummary = sanitizeTopicSummary(merged.summary);
      } catch (error) {
        return { ok: false, error: `话题总述重提炼失败，已保留原摘要不变：${String(error)}` };
      }

      const mergedIndices: [number, number] | undefined = input.msgIndices
        ? [
            Math.min(existing.msgIndices?.[0] ?? input.msgIndices[0], input.msgIndices[0]),
            Math.max(existing.msgIndices?.[1] ?? input.msgIndices[1], input.msgIndices[1]),
          ]
        : existing.msgIndices;

      // 迁移旧条目：canonical 之前创建的 L1 没有 evidence（或 evidence 条数少于
      // sourceTime 段数）。这里按「每个源区间都要有一条证据」补齐，用旧 summary
      // 与旧 summaryTime 作为历史证据；已有的 evidence 原样保留、不删不改。
      const previousEvidence = [...(existing.evidence ?? [])];
      const coveredRanges = previousEvidence.map((item) => item.timeRange);
      for (const range of existing.sourceTime) {
        const covered = coveredRanges.some(
          (known) => toEpochSeconds(known[0]) === toEpochSeconds(range[0])
            && toEpochSeconds(known[1]) === toEpochSeconds(range[1]),
        );
        if (covered) continue;
        previousEvidence.push({
          at: existing.summaryTime,
          timeRange: range,
          summary: existing.summary,
        });
        coveredRanges.push(range);
      }

      const entry: SummaryEntry = {
        level: 1,
        pyramid: PYRAMID,
        // summaryTime 保留首次建立 canonical 的时刻，便于整条摘要按"话题起点"排序稳定。
        summaryTime: existing.summaryTime,
        sourceTime: mergeRanges([...existing.sourceTime, ...input.sourceTime]),
        summary: mergedSummary,
        topicLabel: validated.label,
        id: existing.id,
        ...(existing.userTurns !== undefined || input.userTurns !== undefined
          ? { userTurns: (existing.userTurns ?? 0) + (input.userTurns ?? 0) }
          : {}),
        ...(existing.messageCount !== undefined || input.messageCount !== undefined
          ? { messageCount: (existing.messageCount ?? 0) + (input.messageCount ?? 0) }
          : {}),
        ...(mergedIndices ? { msgIndices: mergedIndices } : {}),
        evidence: [...previousEvidence, evidenceEntry],
      };
      store.append(entry);
      return { ok: true, entries: [entry] };
    },
    async upgrade(label) {
      // Canonical 模式下同一标签只有 1 条 L1，因此 levelThreshold 永远满足不了，
      // 话题金字塔的 L2 实际不可达（topic L2 暂缓，等 canonical 版本化后再做）。
      // 这里保留实现，将来做版本化（旧版本归档成只读 L1）后可以直接复活。
      const validated = validateTopicLabel(label);
      if ("error" in validated) return { ok: false, error: validated.error };
      const store = storeFor(validated.label);
      const level1 = store.read(1);
      const level2 = store.read(2);
      const start = level2.length * options.levelThreshold;
      if (level1.length - start < options.levelThreshold) return { ok: true, entries: [] };
      const window = level1.slice(start, start + options.levelThreshold);
      const distilled = await distillSummary(options.ipu, {
        level: 2,
        kind: "topic",
        sourceText: window.map((entry) => entry.summary).join("\n"),
        compressionRatio: options.compressionRatio,
        topicLabel: validated.label,
      });
      const entry: SummaryEntry = {
        level: 2,
        pyramid: PYRAMID,
        summaryTime: options.clock.now(),
        sourceTime: window.flatMap((item) => item.sourceTime),
        summary: distilled.summary,
        topicLabel: validated.label,
        id: `T-${options.clock.now().replace(/[-: ]/g, "").slice(0, 15)}`,
        ...(window.some((item) => item.userTurns !== undefined)
          ? { userTurns: window.reduce((sum, item) => sum + (item.userTurns ?? 0), 0) }
          : {}),
        ...(window.some((item) => item.messageCount !== undefined)
          ? { messageCount: window.reduce((sum, item) => sum + (item.messageCount ?? 0), 0) }
          : {}),
      };
      store.append(entry);
      return { ok: true, entries: [entry] };
    },
  };
}

