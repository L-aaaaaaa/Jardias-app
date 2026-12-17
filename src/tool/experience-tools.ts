/**
 * 记忆类工具：总结（时间线金字塔）、话题归档、话题召回。
 *
 * 与参考实现对齐：
 *   - `summarize_conversation`：按区间把原文提炼成摘要并从上下文移出；
 *   - `archive_recent_talk`：按话题归档，原文保留，只建索引；
 *   - `recall_topic`：按话题标签把原文召回进上下文。
 */

import type { TimeRange } from "../data-shape/time.ts";
import { toEpochSeconds } from "../data-shape/time.ts";
import type { CallEvent } from "../experience/call-store.ts";
import type { ToolDefinition } from "./registry.ts";

function readTimeRanges(args: Record<string, unknown>, key = "time_ranges"): TimeRange[] {
  const raw = args[key];
  if (!Array.isArray(raw)) return [];
  return raw as TimeRange[];
}

function shortClock(time: string): string {
  return time.slice(11, 19);
}

function countUserTurns(history: Array<{ role: string; time: string }>, ranges: TimeRange[]): number {
  return history.filter((message) => {
    if (message.role !== "user") return false;
    const point = toEpochSeconds(message.time);
    return ranges.some((range) => point >= toEpochSeconds(range[0]) && point <= toEpochSeconds(range[1]));
  }).length;
}

export interface ExperienceToolOptions {
  /** 只读调用事件；用于把用量区间映射回历史时间范围。 */
  readCalls?: (characterName: string) => CallEvent[];
}

export function createExperienceTools(options: ExperienceToolOptions = {}): ToolDefinition[] {
  const summarizeConversation: ToolDefinition = {
    name: "summarize_conversation",
    description: [
      "把一段时间内的对话提炼成**时间线摘要**（L1-*，不标话题），并从块 1 的原文区移出，以释放上下文。",
      "",
      "**用在**：上下文该瘦身、用户说「总结/提炼这段时间」，或只需要压缩不要话题索引时。",
      "**不要用于**：用户说「归档这个话题」并给出话题名——那应该用 `archive_recent_talk`（产出带话题标签的 T-*）。",
      "**不可逆**：原文会离开上下文，之后要继续讨论细节必须先 `recall_topic` 召回。",
      "",
      "**时间区间**：二维数组 `time_ranges`，每项 `[start, end]`；同一话题被别的对话打断时传多段。",
      "时间戳直接复制上下文里 `### [YYYY-MM-DD HH:MM:SS] role` 的字面值，不要估算。",
      "",
      "**先预览**：传 `preview: true` 只返回将影响多少条/多少字符，不落盘；确认后再传 `preview: false` 归档。",
      "**详细程度**：`detail` 可选 `brief`（更短）/ `normal`（默认）/ `detailed`（保留更多细节）。",
      "**保留边界**：`keep_time_ranges` 里的消息保持原文不动，只归档其余消息。",
    ].join("\n"),
    parameters: {
      time_ranges: { type: "array", required: true, description: '如 [["2026-07-19 11:04:57","2026-07-19 11:08:41"]]' },
      preview: { type: "boolean", description: "true 只预览影响面，不写摘要；默认 false" },
      detail: { type: "string", description: "brief / normal / detailed；默认 normal" },
      keep_time_ranges: { type: "array", description: "这些区间内的消息保留原文，不归档" },
    },
    async invoke(context, args) {
      const ranges = readTimeRanges(args);
      if (ranges.length === 0) return { ok: false, text: "[ERR] time_ranges 为空：请从上下文的消息时间戳里复制区间。" };
      const keepRanges = readTimeRanges(args, "keep_time_ranges");
      const detail = typeof args.detail === "string" ? args.detail : undefined;
      const detailRatio = detail === "brief" ? 0.12 : detail === "detailed" ? 0.5 : undefined;
      if (args.preview !== true) {
        const gate = context.experience.requestMemoryAction();
        if (!gate.allowed) return { ok: false, text: `[ERR] ${gate.reason}` };
      }
      let outcome;
      try {
        outcome = await context.experience.archiveHistory({
          timeRanges: ranges,
          ...(keepRanges.length > 0 ? { keepTimeRanges: keepRanges } : {}),
          ...(detailRatio !== undefined ? { detailRatio } : {}),
          preview: args.preview === true,
        });
      } catch (error) {
        if (args.preview !== true) context.experience.releaseMemoryAction();
        throw error;
      }
      if (!outcome.ok) {
        if (args.preview !== true) context.experience.releaseMemoryAction();
        return { ok: false, text: `[ERR] ${outcome.error}` };
      }
      if (outcome.preview) {
        return {
          ok: true,
          text: [
            "[预览] 还没有归档。",
            `  将归档: ${outcome.preview.messageCount} 条消息，${outcome.preview.characters} 字符`,
            `  覆盖区间: ${JSON.stringify(outcome.preview.timeRanges)}`,
            `  详细程度: ${detail ?? "normal"}`,
            "  确认后传 preview: false 再调用一次。",
          ].join("\n"),
        };
      }
      const first = outcome.entries[0];
      const start = first?.sourceTime?.[0]?.[0] ?? ranges[0][0];
      const end = first?.sourceTime?.[first.sourceTime.length - 1]?.[1] ?? ranges[0][1];
      return {
        ok: true,
        text: [
          `[OK] 已总结 ${outcome.entries.length} 条摘要`,
          `  时间: ${start} ~ ${end}`,
          `  摘要: ${first?.summary ?? ""}`,
          `  ID: ${first?.id ?? ""}`,
          `  详细程度: ${detail ?? "normal"}`,
        ].join("\n"),
      };
    },
  };

  const archiveRecentTalk: ToolDefinition = {
    name: "archive_recent_talk",
    description: [
      "按话题归档一段对话：块 1 原文保留，只建立话题索引，之后可以按标签召回。",
      "",
      "**用在**：用户说「归档这个话题」「先放一放」「聊完了」，并给出了话题名或区间。",
      "**与 summarize_conversation 的区别**：这里不删原文，适合「归档但还要继续聊」。",
      "",
      "**参数**：`time_range_start` / `time_range_end` 用上下文里的时间戳字面值；`topic_label` 是话题名，之后召回靠它。",
      "**详细程度**：`detail` 可选 `brief`（更短）/ `normal`（默认）/ `detailed`（保留更多细节），语义与 `summarize_conversation` 一致。",
      "**粒度限制**：按时间区间取整条历史消息，不能从同一条消息中只切出一句话；如果一条消息里混了多个话题，先请用户拆成多条消息，或整条归档。",
    ].join("\n"),
    parameters: {
      time_range_start: { type: "string", required: true, description: "话题起始时间，YYYY-MM-DD HH:MM:SS" },
      time_range_end: { type: "string", required: true, description: "话题结束时间，YYYY-MM-DD HH:MM:SS" },
      topic_label: { type: "string", required: true, description: "话题名，例如「价值本质讨论」" },
      detail: { type: "string", description: "brief / normal / detailed；默认 normal" },
    },
    async invoke(context, args) {
      const start = String(args.time_range_start ?? "");
      const end = String(args.time_range_end ?? "");
      const label = String(args.topic_label ?? "").trim();
      const detail = typeof args.detail === "string" ? args.detail : undefined;
      const detailRatio = detail === "brief" ? 0.12 : detail === "detailed" ? 0.5 : undefined;
      if (label.length === 0) return { ok: false, text: "[ERR] topic_label 不能为空。" };
      let ranges: TimeRange[];
      try {
        toEpochSeconds(start);
        toEpochSeconds(end);
        ranges = [[start, end]];
      } catch {
        return { ok: false, text: "[ERR] 时间格式非法：请使用 YYYY-MM-DD HH:MM:SS。" };
      }
      const gate = context.experience.requestMemoryAction();
      if (!gate.allowed) return { ok: false, text: `[ERR] ${gate.reason}` };
      const turns = countUserTurns(context.experience.history(), ranges);
      let outcome;
      try {
        outcome = await context.experience.archiveTopic({
          label,
          timeRanges: ranges,
          userTurns: turns,
          ...(detailRatio !== undefined ? { detailRatio } : {}),
        });
      } catch (error) {
        context.experience.releaseMemoryAction();
        throw error;
      }
      if (!outcome.ok) {
        context.experience.releaseMemoryAction();
        return { ok: false, text: `[ERR] ${outcome.error}` };
      }
      const entry = outcome.entries[0];
      return {
        ok: true,
        text: [
          `[OK] 话题「${label}」已归档`,
          `  人物: 无特定人物`,
          `  轮次: ${turns} 轮`,
          `  区间数: ${ranges.length}`,
          `  时间: ${start} ~ ${end}`,
          `  摘要: ${entry?.summary ?? ""}`,
          `  ID: ${entry?.id ?? ""}`,
          `  详细程度: ${detail ?? "normal"}`,
        ].join("\n"),
      };
    },
  };

  const recallTopic: ToolDefinition = {
    name: "recall_topic",
    description: [
      "按话题标签把归档过的原文召回进上下文，之后可以继续讨论细节。",
      "",
      "**用在**：用户说「回忆 X 话题」「那天聊了什么细节」。",
      "**只读**：不写历史、不动摘要。",
      "时间区间也可以直接给 `time_ranges`，但优先用 `topic_label`。",
    ].join("\n"),
    parameters: {
      topic_label: { type: "string", description: "要召回的话题名，来自摘要里的 topic_label" },
      time_ranges: { type: "array", description: "可选：直接按区间召回" },
    },
    async invoke(context, args) {
      const label = typeof args.topic_label === "string" ? args.topic_label.trim() : "";
      let ranges = readTimeRanges(args);
      let matchedId = "";
      if (label.length > 0) {
        const entries = context.experience.topicSummaries().filter((entry) => entry.topicLabel === label);
        if (entries.length === 0) return { ok: false, text: `[ERR] 没有找到话题「${label}」的摘要，先确认话题名。` };
        ranges = entries.flatMap((entry) => entry.sourceTime);
        matchedId = entries[0].id ?? "";
      }
      if (ranges.length === 0) return { ok: false, text: "[ERR] 需要 topic_label 或 time_ranges 之一。" };
      const outcome = context.experience.recall({ timeRanges: ranges });
      if (!outcome.ok) return { ok: false, text: `[ERR] ${outcome.entries.map((entry) => entry.text).join("\n")}` };
      const body = outcome.entries[outcome.entries.length - 1]?.text ?? "";
      const header = label.length > 0 ? `[话题回想] 找到「${label}」（ID: ${matchedId}）` : "[话题回想] 按区间召回";
      return { ok: true, text: `${header}\n将以下内容注入上下文：\n\n${body}` };
    },
  };

  const upgradeTopic: ToolDefinition = {
    name: "upgrade_topic",
    description: [
      "把某个话题的 L1 摘要按 `levelThreshold` 合并成更高一层（话题金字塔升级）。",
      "",
      "**用在**：同一话题已经积累多条 L1，想用更少的条目保留长期脉络时。",
      "**不自动**：话题金字塔只在你显式调用时升级；时间线金字塔到阈值会自动升级。",
    ].join("\n"),
    parameters: {
      topic_label: { type: "string", required: true, description: "要升级的话题名" },
    },
    async invoke(context, args) {
      const label = String(args.topic_label ?? "").trim();
      if (label.length === 0) return { ok: false, text: "[ERR] topic_label 不能为空。" };
      const outcome = await context.experience.upgradeTopic(label);
      if (!outcome.ok) return { ok: false, text: `[ERR] ${outcome.error}` };
      if (outcome.entries.length === 0) return { ok: true, text: `话题「${label}」还没有足够的 L1 可以升级。` };
      return {
        ok: true,
        text: `[OK] 话题「${label}」已升级 ${outcome.entries.length} 条：${outcome.entries.map((entry) => entry.id ?? "").join(", ")}`,
      };
    },
  };

  const usageRange: ToolDefinition = {
    name: "usage_range",
    description: [
      "只读：查看一段模型调用的用量、费用和有效用量，并把调用区间映射成历史时间范围。",
      "",
      "**用于**：在决定归档哪段记忆前，先判断这段调用花了多少钱、有效用量多大、是否值得保留原文。",
      "**输入**：`time_ranges`（历史消息时间）或 `from_call` / `to_call`（调用序号，从 1 开始）；至少给一种。",
      "**输出**：调用数、首末时间、费用、均价、未命中输入、缓存、输出、有效用量、缓存命中率，以及可直接传给 `summarize_conversation` 的 `time_ranges`。",
      "**不返回**用户正文或工具输出正文，只返回统计。",
    ].join("\n"),
    parameters: {
      time_ranges: { type: "array", description: "可选；二维时间区间，如 [[\"2026-12-12 13:00:00\",\"2026-12-12 13:20:00\"]]" },
      from_call: { type: "number", description: "可选；起始调用序号，从 1 开始" },
      to_call: { type: "number", description: "可选；结束调用序号（含）" },
    },
    async invoke(context, args) {
      if (!options.readCalls) return { ok: false, text: "[ERR] 调用事件未接入，无法统计用量。" };
      const all = options.readCalls(context.characterName);
      if (all.length === 0) return { ok: false, text: "[ERR] 这个角色还没有模型调用记录。" };
      const ranges = readTimeRanges(args);
      const fromCall = typeof args.from_call === "number" && Number.isFinite(args.from_call) ? Math.floor(args.from_call) : null;
      const toCall = typeof args.to_call === "number" && Number.isFinite(args.to_call) ? Math.floor(args.to_call) : null;
      if (ranges.length === 0 && fromCall === null && toCall === null) {
        return { ok: false, text: "[ERR] 至少给 time_ranges 或 from_call/to_call 之一。" };
      }

      const indexed = all.map((event, index) => ({ event, index: index + 1 }));
      let selected = indexed;
      if (fromCall !== null || toCall !== null) {
        const start = Math.max(1, Math.min(fromCall ?? 1, toCall ?? fromCall ?? 1));
        const end = Math.max(start, Math.min(toCall ?? Number.MAX_SAFE_INTEGER, all.length));
        selected = selected.filter((item) => item.index >= start && item.index <= end);
      }
      if (ranges.length > 0) {
        selected = selected.filter((item) => ranges.some(([start, end]) => item.event.at >= start && item.event.at <= end));
      }
      if (selected.length === 0) return { ok: false, text: "[ERR] 这个区间没有命中模型调用。" };

      const first = selected[0];
      const last = selected[selected.length - 1];
      const calls = selected.map((item) => item.event);
      const input = calls.reduce((sum, call) => sum + Math.max(0, Number(call.inputTokens) || 0), 0);
      const cached = calls.reduce((sum, call) => sum + Math.max(0, Number(call.cachedInputTokens) || 0), 0);
      const output = calls.reduce((sum, call) => sum + Math.max(0, Number(call.outputTokens) || 0), 0);
      const effective = calls.reduce((sum, call) => sum + Math.max(0, call.inputTokens - call.cachedInputTokens) + Math.max(0, call.outputTokens), 0);
      const cost = calls.reduce((sum, call) => sum + Math.max(0, Number(call.costUsd) || 0), 0);
      const cacheRate = input > 0 ? (cached / input) * 100 : 0;
      const summaries = context.experience.summaries();
      const isCovered = (time: string) => summaries.some((entry) =>
        entry.sourceTime.some(([start, end]) => time >= start && time <= end));
      const covered = selected.filter((item) => isCovered(item.event.at));
      const uncovered = selected.filter((item) => !isCovered(item.event.at));
      const archiveRanges: TimeRange[] = uncovered.length > 0
        ? [[uncovered[0].event.at, uncovered[uncovered.length - 1].event.at]]
        : [];
      const lines = [
        `[OK] 调用 #${first.index} ~ #${last.index}（${calls.length} 次）`,
        `  时间: ${first.event.at} ~ ${last.event.at}`,
        `  费用: $${cost.toFixed(4)}（约 ¥${(cost * 7.2).toFixed(2)}）`,
        `  均价: $${(cost / calls.length).toFixed(6)}`,
        `  未命中输入: ${input - cached} token`,
        `  缓存命中: ${cached} token（${cacheRate.toFixed(1)}%）`,
        `  输出: ${output} token`,
        `  有效用量: ${effective} token`,
        `  已覆盖: ${covered.length} 次 / 未覆盖: ${uncovered.length} 次`,
        `  可归档时间范围: ${JSON.stringify(archiveRanges)}`,
      ];
      return { ok: true, text: lines.join("\n") };
    },
  };

  const rollbackSummary: ToolDefinition = {
    name: "rollback_summary",
    description: [
      "撤销一条 **L1** 摘要，让被它移出的原文重新回到近期区。",
      "",
      "**用在**：摘要写坏了、误归档、或你发现关键内容没被保留，需要回滚时。",
      "**只能回滚 L1**：L2/L3 依赖 L1，不能直接删；先回滚底层再重建。",
      "**有副作用**：会删除摘要文件和对应压缩台账，然后重渲染上下文。",
    ].join("\n"),
    parameters: {
      id: { type: "string", required: true, description: "要回滚的 L1 摘要 id，例如 L1-20261212133142" },
    },
    async invoke(context, args) {
      const id = String(args.id ?? "").trim();
      if (id.length === 0) return { ok: false, text: "[ERR] id 不能为空。" };
      const outcome = context.experience.rollbackSummary(id);
      return outcome.ok
        ? { ok: true, text: `[OK] 已回滚 ${id}，原文重新进入近期区。` }
        : { ok: false, text: `[ERR] ${outcome.error}` };
    },
  };

  const updateIdentity: ToolDefinition = {
    name: "update_identity",
    description: [
      "改写你自己的身份（系统提示词里的「## 身份」一节）。",
      "",
      "**使用场景**：用户要求改人设、换语气、加一条行为准则；或你自己判断需要调整身份时。",
      "改写后**下一轮起生效**，本轮已经拼好的上下文不变。命名体系、引擎、运行环境几节会保留，只替换身份正文。",
    ].join("\n"),
    parameters: {
      system_prompt: { type: "string", required: true, description: "新的身份正文（会替换「## 身份」一节）" },
    },
    async invoke(context, args) {
      const text = String(args.system_prompt).trim();
      if (text.length === 0) return { ok: false, text: "身份设定不能为空。" };
      context.experience.updateIdentity(text);
      return { ok: true, text: `[OK] 身份已更新（${text.length} 字），下一轮起生效。` };
    },
  };

  return [summarizeConversation, archiveRecentTalk, upgradeTopic, recallTopic, usageRange, rollbackSummary, updateIdentity];
}
