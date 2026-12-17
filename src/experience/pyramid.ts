/**
 * 金字塔：归档与升级。
 *
 * 升级是入口递归——archive(level) 成功后检查是否满额，满额即 archive(level+1)，
 * 没有单独的"升级任务"。
 */

import type { Clock } from "../common/clock.ts";
import type { PyramidPolicy } from "../data-shape/config.ts";
import type { SummaryEntry } from "../data-shape/summary.ts";
import type { TimeRange } from "../data-shape/time.ts";
import type { IPU } from "../ipu/ipu.ts";
import { distillSummary } from "./distill.ts";
import type { LayerStore } from "./layer-store.ts";

export interface PyramidOptions {
  layerStore: LayerStore;
  ipu: IPU;
  policy: PyramidPolicy;
  clock: Clock;
}

export interface ArchiveInput {
  /** L1 的覆盖原文；level > 1 时由窗口自动推导，传空字符串。 */
  sourceText: string;
  /** L1 的来源区间；level > 1 时为子层区间的扁平拼接。 */
  sourceTime: TimeRange[];
  /** 覆盖的原文条数与其中的用户轮次（L2 由窗口汇总）。 */
  messageCount?: number;
  userTurns?: number;
  msgIndices?: [number, number];
  /** 本次 L1 的压缩比；不给用策略默认值。 */
  compressionRatio?: number;
}

export interface PyramidService {
  /** 读取全部层的摘要（用于覆盖过滤）。 */
  summaries(): SummaryEntry[];
  /** 归档入口：从 level 1 开始，满额自动向上递归。 */
  archive(input: ArchiveInput): Promise<SummaryEntry[]>;
}

export function createPyramid(options: PyramidOptions): PyramidService {
  const { layerStore, ipu, policy, clock } = options;

  function summaries(): SummaryEntry[] {
    const all: SummaryEntry[] = [];
    // 只读真正写过文件的层：长期档案里空层很多，逐层探测是白读。
    for (const level of layerStore.levels()) all.push(...layerStore.read(level));
    return all;
  }

  function needsUpperLevel(level: number): boolean {
    if (level >= policy.maxLevel) return false;
    const current = layerStore.read(level).length;
    const upper = layerStore.read(level + 1).length;
    return current - upper * policy.levelThreshold >= policy.levelThreshold;
  }

  function takeWindow(level: number): SummaryEntry[] {
    const upperCount = layerStore.read(level + 1).length;
    const start = upperCount * policy.levelThreshold;
    return layerStore.read(level).slice(start, start + policy.levelThreshold);
  }

  async function archiveAtLevel(level: number, input: ArchiveInput): Promise<SummaryEntry[]> {
    let sourceText = input.sourceText;
    let sourceTime = input.sourceTime;
    if (level > 1) {
      const window = takeWindow(level - 1);
      if (window.length < policy.levelThreshold) return [];
      sourceText = window.map((entry) => entry.summary).join("\n");
      sourceTime = window.flatMap((entry) => entry.sourceTime);
    }
    const distilled = await distillSummary(ipu, {
      level,
      kind: "history",
      sourceText,
      compressionRatio: input.compressionRatio ?? policy.compressionRatio,
    });
    const summaryTime = clock.now();
    const window = level > 1 ? takeWindow(level - 1) : [];
    const entry: SummaryEntry = {
      level,
      pyramid: "history",
      summaryTime,
      sourceTime,
      summary: distilled.summary,
      id: `L${level}-${summaryTime.replace(/[-: ]/g, "").slice(0, 15)}`,
      ...(level > 1
        ? {
            messageCount: window.reduce((sum, item) => sum + (item.messageCount ?? 0), 0),
            userTurns: window.reduce((sum, item) => sum + (item.userTurns ?? 0), 0),
            ...(window.length > 0
              ? {
                  msgIndices: [
                    window[0].msgIndices?.[0] ?? 0,
                    window[window.length - 1].msgIndices?.[1] ?? 0,
                  ] as [number, number],
                }
              : {}),
          }
        : {
            ...(input.messageCount !== undefined ? { messageCount: input.messageCount } : {}),
            ...(input.userTurns !== undefined ? { userTurns: input.userTurns } : {}),
            ...(input.msgIndices ? { msgIndices: input.msgIndices } : {}),
          }),
    };
    layerStore.append(entry);
    const created: SummaryEntry[] = [entry];
    if (needsUpperLevel(level)) {
      created.push(...(await archiveAtLevel(level + 1, {
        sourceText: "",
        sourceTime: [],
        ...(input.compressionRatio !== undefined ? { compressionRatio: input.compressionRatio } : {}),
      })));
    }
    return created;
  }

  return {
    summaries,
    archive(input) {
      return archiveAtLevel(1, input);
    },
  };
}


