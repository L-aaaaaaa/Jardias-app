/**
 * 轮次控制器：一轮 = 追加历史 → 阈值到了就归档。
 * 触发器只做"判定 + 参数准备"，归档逻辑全在金字塔里。
 */

import { join } from "node:path";
import type { Clock } from "../common/clock.ts";
import type { PyramidPolicy } from "../data-shape/config.ts";
import type { ExperienceDocument, RenderedMessageInput } from "../data-shape/experience.ts";
import type { HistoryMessage } from "../data-shape/message.ts";
import type { SummaryEntry } from "../data-shape/summary.ts";
import type { TimeRange } from "../data-shape/time.ts";
import { computeCoverage } from "./coverage.ts";
import type { HistoryStore } from "./history-store.ts";
import { appendCompressionLog, compressionId } from "./compression-log.ts";
import { sliceHistoryByRanges } from "./history-slice.ts";
import type { PyramidService } from "./pyramid.ts";
import type { TopicOutcome, TopicService } from "./topic.ts";

export interface RoundInput {
  userText: string;
  assistantText: string;
  /** 用户消息是否已经由调用方先落库（真实回合要先落库，保证不丢）。 */
  userMessageAlreadyAppended?: boolean;
  reasoning?: string;
  usage?: import("../data-shape/message.ts").MessageUsage;
  serverSearches?: import("../data-shape/message.ts").HistoryServerSearch[];
}

export interface RoundOutcome {
  roundIndex: number;
  archived: SummaryEntry[];
}

export interface DocumentRequest {
  systemPrompt: string;
  /** 只在本轮生效、不落盘的系统级补丁（例如提示词协议的工具目录）。 */
  systemAppendix?: string;
  state?: string;
  tools?: import("../data-shape/experience.ts").DocumentTool[];
  /** 临时加载的长尾工具：定义进块 2，不进 tools 字段。 */
  extraTools?: import("../data-shape/experience.ts").DocumentTool[];
  /** 块 3 的正文（已渲染好）与媒体清单。 */
  userMessage?: string | null;
  userMedia?: import("../data-shape/experience.ts").ExperienceDocument["userMedia"];
  /** 临时注入：本轮的回忆产物，不落盘，下一轮重建即消失。 */
  transient?: RenderedMessageInput[];
  /** 从原文区排除的消息 id（当轮用户消息已落库，但还没到"历史"里）。 */
  excludeMessageIds?: number[];
}

export interface RoundController {
  runRound(input: RoundInput): Promise<RoundOutcome>;
  /** 手动归档：供工具调用与测试使用。 */
  archiveRecentRounds(): Promise<SummaryEntry[]>;
  /** 话题归档：只建索引，不动原文区。 */
  archiveTopic(request: TopicArchiveRequest): Promise<TopicOutcome>;
  /** 时间线归档：按明确区间归档（工具调用走这条）。 */
  archiveHistory(request: HistoryArchiveRequest): Promise<HistoryArchiveOutcome>;
  buildDocument(request: DocumentRequest): ExperienceDocument;
  history(): HistoryMessage[];
}

export interface TopicArchiveRequest {
  label: string;
  timeRanges: TimeRange[];
  userTurns?: number;
  /** 本次话题摘要的压缩比；不传用话题金字塔的默认策略值。 */
  detailRatio?: number;
}

export interface HistoryArchiveRequest {
  timeRanges: TimeRange[];
  /** 这些区间里的消息不归档，原文保留。 */
  keepTimeRanges?: TimeRange[];
  /** 本次摘要的压缩比；不传用策略默认值。 */
  detailRatio?: number;
  /** 只预览影响面，不落盘。 */
  preview?: boolean;
}

export interface HistoryArchivePreview {
  messageCount: number;
  characters: number;
  timeRanges: TimeRange[];
}

export interface HistoryArchiveOutcome {
  ok: boolean;
  entries: SummaryEntry[];
  error?: string;
  preview?: HistoryArchivePreview;
}

export interface RoundControllerOptions {
  historyStore: HistoryStore;
  pyramid: PyramidService;
  policy: PyramidPolicy;
  clock: Clock;
  topicService?: TopicService;
  /** summaries 目录（写 compression_log 用）；没给就不记台账。 */
  summariesDirectory?: string;
}

/** 把未覆盖消息按 user 边界切成轮次，取最后 N 轮。 */
export function selectRecentRounds(messages: HistoryMessage[], roundCount: number): HistoryMessage[] {
  const rounds: HistoryMessage[][] = [];
  for (const message of messages) {
    if (message.role === "user" || rounds.length === 0) {
      rounds.push([message]);
      continue;
    }
    rounds[rounds.length - 1].push(message);
  }
  return rounds.slice(-roundCount).flat();
}

export function createRoundController(options: RoundControllerOptions): RoundController {
  const { historyStore, pyramid, policy, clock, topicService, summariesDirectory } = options;
  let roundIndex = 0;

  async function archiveRecentRounds(): Promise<SummaryEntry[]> {
    const history = historyStore.readAll();
    const coverage = computeCoverage({ summaries: pyramid.summaries(), history });
    const rounds = selectRecentRounds(coverage.recent, policy.triggerRounds);
    if (rounds.length === 0) return [];
    const sourceText = rounds.map((message) => message.text).join("\n");
    const sourceTime: Array<[string, string]> = [[rounds[0].time, rounds[rounds.length - 1].time]];
    return pyramid.archive({ sourceText, sourceTime });
  }

  return {
    history() {
      return historyStore.readAll();
    },
    async runRound(input) {
      if (!input.userMessageAlreadyAppended) {
        historyStore.append({ role: "user", text: input.userText, time: clock.now() });
      }
      historyStore.append({
        role: "assistant",
        text: input.assistantText,
        time: clock.now(),
        ...(input.reasoning ? { reasoning: input.reasoning } : {}),
        ...(input.usage ? { usage: input.usage } : {}),
        ...(input.serverSearches && input.serverSearches.length > 0 ? { serverSearches: input.serverSearches } : {}),
      });
      roundIndex += 1;
      if (roundIndex % policy.triggerRounds !== 0) return { roundIndex, archived: [] };
      return { roundIndex, archived: await archiveRecentRounds() };
    },
    archiveRecentRounds,
    async archiveTopic(request) {
      if (!topicService) return { ok: false, error: "话题金字塔未装配。" };
      const history = historyStore.readAll();
      const { segments } = sliceHistoryByRanges({ history, timeRanges: request.timeRanges });
      if (segments.length === 0) return { ok: false, error: "归档区间在历史中没有命中，请检查 source_time。" };
      const sourceText = segments.flat().map((message) => message.text).join("\n");
      const messages = segments.flat();
      const ids = messages.map((message) => message.id);
      const outcome = await topicService.archive({
        label: request.label,
        sourceText,
        sourceTime: request.timeRanges,
        messageCount: messages.length,
        ...(ids.length > 0 ? { msgIndices: [Math.min(...ids), Math.max(...ids)] as [number, number] } : {}),
        ...(request.userTurns !== undefined ? { userTurns: request.userTurns } : {}),
        ...(request.detailRatio !== undefined ? { compressionRatio: request.detailRatio } : {}),
      });
      if (outcome.ok) {
        const at = clock.now();
        const messages = segments.flat();
        if (summariesDirectory) appendCompressionLog(summariesDirectory, {
          id: compressionId(at),
          source: "archive_recent_talk",
          l1_id: outcome.entries[0]?.id ?? "",
          abs_from: Math.min(...messages.map((message) => message.id)),
          abs_to: Math.max(...messages.map((message) => message.id)),
          compressed_at: at,
        });
      }
      return outcome;
    },
    async archiveHistory(request) {
      const history = historyStore.readAll();
      const { segments, total } = sliceHistoryByRanges({ history, timeRanges: request.timeRanges });
      if (total === 0) return { ok: false, entries: [], error: "归档区间在历史中没有命中，请检查 source_time。" };
      const coverage = computeCoverage({ summaries: pyramid.summaries(), history });
      const uncoveredIds = new Set(coverage.recent.map((message) => message.id));
      const uncovered = segments.flat().filter((message) => uncoveredIds.has(message.id));
      if (uncovered.length === 0) {
        return { ok: false, entries: [], error: "该区间已被摘要覆盖，无需重复归档。" };
      }
      const keep = request.keepTimeRanges ?? [];
      const archived = uncovered.filter((message) => !keep.some(([start, end]) => message.time >= start && message.time <= end));
      if (archived.length === 0) {
        return { ok: false, entries: [], error: "该区间内需要归档的消息都被 keep_time_ranges 保留了。" };
      }
      const sourceText = archived.map((message) => message.text).join("\n");
      // 有保留区间时，覆盖范围必须收紧到真正归档的消息，否则会把保留消息一起覆盖掉。
      const sourceTime: TimeRange[] = keep.length === 0
        ? request.timeRanges
        : archived.map((message) => [message.time, message.time] as TimeRange);
      if (request.preview === true) {
        return {
          ok: true,
          entries: [],
          preview: {
            messageCount: archived.length,
            characters: sourceText.length,
            timeRanges: sourceTime,
          },
        };
      }
      // 同一区间重试：如果上一次已经写成了 L1，直接复用，避免退额度后重复归档。
      const timeKey = JSON.stringify(sourceTime);
      const existing = pyramid.summaries().filter(
        (entry) => entry.level === 1 && JSON.stringify(entry.sourceTime) === timeKey,
      );
      if (existing.length > 0) {
        return { ok: true, entries: existing };
      }
      const entries = await pyramid.archive({
        sourceText,
        sourceTime,
        messageCount: archived.length,
        userTurns: archived.filter((message) => message.role === "user").length,
        msgIndices: [Math.min(...archived.map((message) => message.id)), Math.max(...archived.map((message) => message.id))],
        ...(request.detailRatio !== undefined ? { compressionRatio: request.detailRatio } : {}),
      });
      const at = clock.now();
      if (summariesDirectory) {
        try {
          appendCompressionLog(summariesDirectory, {
            id: compressionId(at),
            source: "summarize_conversation",
            l1_id: entries[0]?.id ?? "",
            abs_from: Math.min(...archived.map((message) => message.id)),
            abs_to: Math.max(...archived.map((message) => message.id)),
            compressed_at: at,
          });
        } catch {
          // 摘要已经落盘，台账是辅助索引；台账失败不能把成功归档反判成失败。
        }
      }
      return { ok: true, entries };
    },
    buildDocument(request) {
      const history = historyStore.readAll();
      const coverage = computeCoverage({ summaries: pyramid.summaries(), history });
      const excluded = new Set(request.excludeMessageIds ?? []);
      const appendix = request.systemAppendix?.trim();
      return {
        systemPrompt: appendix && appendix.length > 0
          ? [request.systemPrompt, appendix].filter((part) => part.length > 0).join("\n\n")
          : request.systemPrompt,
        state: request.state ?? "",
        tools: request.tools ?? [],
        ...(request.extraTools && request.extraTools.length > 0 ? { extraTools: request.extraTools } : {}),
        timeline: coverage.injected,
        topics: topicService ? topicService.summaries() : [],
        documents: [],
        recent: coverage.recent.filter((message) => !excluded.has(message.id)),
        transient: request.transient ?? [],
        userMessage: request.userMessage ?? null,
        ...(request.userMedia && request.userMedia.length > 0 ? { userMedia: request.userMedia } : {}),
      };
    },
  };
}
