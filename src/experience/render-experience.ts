/**
 * 经验文档渲染器：一份文档 → 一份 markdown → 四条 message。
 *
 * 渲染是纯函数：同一份文档渲染两次字节一致。
 * 四块按固定锚点切分，锚点顺序即 message 顺序。
 */

import type { ExperienceDocument, RenderedMessageInput } from "../data-shape/experience.ts";
import type { HistoryToolCall } from "../data-shape/message.ts";
import type { SummaryEntry } from "../data-shape/summary.ts";
import { toBlockSummary } from "./summary-serialization.ts";
import { domainOf, groupOf, RESIDENT_DOMAINS } from "../tool/catalog.ts";
import { toIPUToolSchema } from "../tool/schema.ts";

const PLACEHOLDER = "（暂无）";
const STATE_PLACEHOLDER = "（暂无状态数据）";
const WAITING_PLACEHOLDER = "（等待用户输入）";

/** 块 2 里工具段的锚点：上下文帧靠它把"定义"解析成请求的 tools 字段。 */
/** 工具定义段在文档最前面：请求里它是顶层 `tools` 字段，供应商渲染在 messages 之前。 */
export const TOOL_CHANNEL_ANCHOR = "<!--_tools_-->";

export function anchorOf(index: number): string {
  return `<!--_msg_${index}_-->`;
}

/**
 * 内容里出现锚点字样时把它废掉。
 *
 * 锚点是普通 HTML 注释，模型完全可能在回复里引用它（"文档结构长这样：<!--_msg_0_-->"），
 * 甚至读源码时把锚点原样带回历史。一旦内容里混进真的锚点，splitMessages 就会数出 8 个，
 * 整个文档解析失败——而且失败发生在 runTurn 拼装阶段，表现为"发了消息没有回复"。
 * 这里插入一个零宽空格（视觉不可见），让内容永远伪造不出锚点。
 */
function defuseAnchors(text: string): string {
  return text.replace(/<!--_((?:msg_\d)|tools)_-->/g, (_match, name: string) => `<!--\u200B_${name}_-->`);
}

/** 选围栏：内容里已有 n 个反引号时，外层用 n+1 个（至少 3 个）。 */
export function selectFence(text: string): string {
  const runs = text.match(/`+/g) ?? [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 2);
  return "`".repeat(longest + 1);
}

function renderSummarySection(entries: SummaryEntry[]): string {
  if (entries.length === 0) return PLACEHOLDER;
  const payload = entries.map(toBlockSummary);
  return ["```json", JSON.stringify(payload, null, 2), "```"].join("\n");
}

/** 对话行渲染：近期原文、回忆产物、未来任何注入都复用这一个函数。 */
function formatToolArguments(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw));
  } catch {
    return raw;
  }
}

/** 工具调用块：参考实现里 assistant 带 tool_calls 时只渲染这一段。 */
function renderToolCalls(calls: HistoryToolCall[]): string {
  const lines = calls.map((call) => `  ${call.name}(${formatToolArguments(call.arguments)})`);
  return ["[tool_calls]", ...lines].join("\n");
}

export function renderRecentMessage(message: RenderedMessageInput, includeReasoning = false): string {
  const isTool = message.role === "tool";
  const heading = isTool ? `tool(${message.toolName ?? ""})` : message.role;
  const attachmentLine = renderAttachmentLine(message.attachments);
  const answerBody =
    message.toolCalls && message.toolCalls.length > 0
      ? renderToolCalls(message.toolCalls)
      : isTool
        ? `[tool_call: ${message.toolName ?? ""}]\n${message.text}`
        : message.text;
  const reasoning = includeReasoning && !isTool && message.role === "assistant"
    ? String(message.reasoning ?? "").trim()
    : "";
  const body = reasoning.length > 0 ? `[reasoning]\n${reasoning}\n\n${answerBody}` : answerBody;
  const withAttachments = attachmentLine.length > 0 ? `${body}\n${attachmentLine}` : body;
  const withSource = message.role === "user" && message.source
    ? `[来源：${message.source}]\n${withAttachments}`
    : withAttachments;
  const fence = selectFence(withSource);
  return [`### [${message.time}] ${heading}`, "", fence + "text", withSource, fence].join("\n");
}

/** 附件只留"有几张/几段"；图片字节由请求层按活跃历史重投影回原消息。 */
export function renderAttachmentLine(attachments: RenderedMessageInput["attachments"]): string {
  if (!attachments || attachments.length === 0) return "";
  let images = 0;
  let videos = 0;
  let files = 0;
  for (const attachment of attachments) {
    if (attachment.mime.startsWith("image/")) images += 1;
    else if (attachment.mime.startsWith("video/")) videos += 1;
    else files += 1;
  }
  const parts = [
    images > 0 ? `图片 ${images} 张` : "",
    videos > 0 ? `视频 ${videos} 段` : "",
    files > 0 ? `文件 ${files} 个` : "",
  ].filter((part) => part.length > 0);
  return `[附件：${parts.join("、")}]`;
}

/**
 * 原文区正文：只渲染消息本身（system_trigger 进历史但不进文档）。
 * 无消息时返回空串——占位「（暂无）」由块 1 头部逻辑补，这样空→非空的追加才能与全量渲染字节一致。
 */
function renderRecentBody(messages: RenderedMessageInput[], includeReasoning = false): string {
  const visible = messages.filter((message) => message.role !== "system_trigger");
  if (visible.length === 0) return "";
  return defuseAnchors(visible.map((message) => renderRecentMessage(message, includeReasoning)).join("\n\n"));
}

/** 块 1 头部：`# 历史` + 摘要区 + `## 近期对话原文`，不含原文正文。 */
export function renderMsg1Header(entries: SummaryEntry[]): string {
  return defuseAnchors([
    "# 历史",
    "",
    "## 摘要",
    "",
    renderSummarySection(entries),
    "",
    "## 近期对话原文",
  ].join("\n"));
}

function bodyToBlock1(head: string, body: string): string {
  return body.length > 0 ? `${head}\n\n${body}` : `${head}\n\n${PLACEHOLDER}`;
}

export interface Msg1Parts {
  head: string;
  body: string;
  prefix: string;
}

/** 全量渲染块 1：摘要区 + 原文区，空原文区用占位。 */
export function composeMsg1(entries: SummaryEntry[], messages: RenderedMessageInput[], includeReasoning = false): Msg1Parts {
  const head = renderMsg1Header(entries);
  const body = renderRecentBody(messages, includeReasoning);
  return { head, body, prefix: bodyToBlock1(head, body) };
}

/** 增量渲染块 1：在既有正文后追加新消息，结果与全量渲染逐字节一致。 */
export function appendMsg1(head: string, prevBody: string, newMessages: RenderedMessageInput[], includeReasoning = false): Msg1Parts {
  const tail = renderRecentBody(newMessages, includeReasoning);
  const body = tail.length === 0 ? prevBody : prevBody.length > 0 ? `${prevBody}\n\n${tail}` : tail;
  return { head, body, prefix: bodyToBlock1(head, body) };
}

/** 整块渲染的便捷入口（内部走 composeMsg1）。 */
export function renderMsg1(entries: SummaryEntry[], messages: RenderedMessageInput[], includeReasoning = false): string {
  return composeMsg1(entries, messages, includeReasoning).prefix;
}

export function renderExperience(document: ExperienceDocument): string {
  const block0 = defuseAnchors(["# 系统提示词", "", document.systemPrompt || PLACEHOLDER].join("\n"));
  // 块 1 是历史，块 2 是临时工具，块 3 是状态，块 4 是本轮用户消息：
  // 先看"发生过什么"，再看"手上多了哪些工具"，然后"现在到哪"。
  // 参考实现：摘要区是一个 `## 摘要` + 单个 JSON 数组，话题摘要与时间线摘要混排。
  // 块 1 是历史：有持久化前缀就直接用（append-only，缓存友好），否则全量渲染。
  const summaryEntries = [...document.timeline, ...document.topics, ...document.documents];
  const block1 = document.msg1
    ? document.msg1.prefix
    : composeMsg1(summaryEntries, [...document.recent, ...document.transient], document.reasoningInContext === true).prefix;
  const block2 = defuseAnchors(["# 临时工具", "", renderExtraTools(document.extraTools ?? [])].join("\n"));
  const block3 = defuseAnchors([
    "# 状态",
    "",
    document.state || STATE_PLACEHOLDER,
  ]
    .filter((part) => part.length > 0)
    .join("\n\n"));
  const block4 = defuseAnchors(
    document.userMessage && document.userMessage.length > 0 ? document.userMessage : WAITING_PLACEHOLDER,
  );
  const messages = [block0, block1, block2, block3, block4]
    .map((block, index) => `${anchorOf(index)}\n\n${block}`)
    .join("\n\n");
  const tools = renderToolChannel(document.tools ?? []);
  return (tools.length > 0 ? `${tools}\n\n${messages}` : messages) + "\n";
}

/**
 * 工具描述原样保留（它本来就是按人读的 markdown 写的），只把 "**标签**：…" 这类行
 * 转成列表项，免得三个标签挤成一段。
 */
function renderDescription(description: string): string {
  return String(description ?? "")
    .split(/\n\s*\n/)
    .map((paragraph) =>
      paragraph
        .split("\n")
        .map((line) => {
          const trimmed = line.trim();
          if (/^[-*]\s+/.test(trimmed)) return trimmed;
          if (/^\*\*[^*]+\*\*\s*[:：]/.test(trimmed)) return `- ${trimmed}`;
          return trimmed;
        })
        .join("\n"),
    )
    .filter((block) => block.trim().length > 0)
    .join("\n\n");
}

/** 参数表：每个参数一行，标清必填与类型（内部 ParameterSchema，不是 JSON Schema）。 */
function renderParameters(tool: ExperienceDocument["tools"][number]): string {
  const entries = Object.entries(tool.parameters);
  if (entries.length === 0) return "";
  const lines = entries.map(([key, raw]) => {
    const field = raw as { type?: unknown; required?: unknown; description?: unknown };
    const type = typeof field.type === "string" ? field.type : "unknown";
    const marks = `${field.required === true ? "**必填**" : "可选"} · ${type}`;
    const hint = typeof field.description === "string" ? field.description.trim() : "";
    return hint.length > 0 ? `- \`${key}\`（${marks}）：${hint}` : `- \`${key}\`（${marks}）`;
  });
  return ["参数：", "", ...lines].join("\n");
}

/**
 * 工具通道（文档最前面，`<!--_tools_-->` 锚点）。
 *
 * 一个常驻工具一节：人读的描述 + 参数表 + 一行紧凑 JSON。
 * 那行 JSON 就是请求 `tools` 字段里的这个工具，机器只解析它（`field` 投影时整段正文都会丢掉，
 * 所以人读部分的详略对上下文没有成本）。
 */
export function renderToolChannel(tools: ExperienceDocument["tools"]): string {
  if (tools.length === 0) return "";
  const buckets = new Map<string, ExperienceDocument["tools"]>();
  for (const tool of tools) {
    const domain = domainOf(tool.name);
    const list = buckets.get(domain.id) ?? [];
    list.push(tool);
    buckets.set(domain.id, list);
  }
  // 组间顺序 = 功能域表顺序；组内顺序 = 表里列的顺序（读→写→改→…），给人一条叙述线。
  const ordered = RESIDENT_DOMAINS
    .map((domain) => ({ domain, list: buckets.get(domain.id) ?? [] }))
    .filter((entry) => entry.list.length > 0);
  const others = buckets.get("other") ?? [];
  for (const entry of ordered) {
    const order = entry.domain.names;
    entry.list.sort((left, right) => {
      const leftAt = order.indexOf(left.name);
      const rightAt = order.indexOf(right.name);
      return (leftAt === -1 ? order.length : leftAt) - (rightAt === -1 ? order.length : rightAt);
    });
  }
  const lines = [
    "# 常驻工具",
    "",
    "> 这一段在请求里是顶层 `tools` 字段（位置在消息之前）。人读每个小节，机器只解析每节末尾那行 JSON。",
  ];
  const renderGroup = (label: string, hint: string, list: ExperienceDocument["tools"]): void => {
    lines.push("", `## ${label} · ${list.length} 个 · ${hint}`);
    for (const tool of list) {
      lines.push("", `### ${tool.name}`, "");
      const description = renderDescription(tool.description);
      if (description.length > 0) lines.push(description);
      const parameters = renderParameters(tool);
      if (parameters.length > 0) lines.push("", parameters);
      const payload = JSON.stringify(toIPUToolSchema(tool as unknown as Parameters<typeof toIPUToolSchema>[0]));
      // 围栏必须比 JSON 里最长的反引号串更长，否则描述里的 ``` 会提前闭合围栏。
      const fence = selectFence(payload);
      lines.push("", `${fence}json`, payload, fence);
    }
  };
  for (const entry of ordered) renderGroup(entry.domain.label, entry.domain.hint, entry.list);
  if (others.length > 0) {
    const domain = domainOf(others[0]!.name);
    renderGroup(domain.label, domain.hint, others);
  }
  // 工具描述也可能引用锚点字样（例如读过本文件源码的工具结果），同样要废掉。
  return `${TOOL_CHANNEL_ANCHOR}\n\n${defuseAnchors(lines.join("\n"))}`;
}

/**
 * 「# 临时工具」块（独立的一条消息）：
 * 已加载的长尾工具只有一个落点——它们的定义只在上下文里出现一次，就是这里。
 */
function renderExtraTools(extraTools: NonNullable<ExperienceDocument["extraTools"]>): string {
  if (extraTools.length === 0) return PLACEHOLDER;
  const groups = new Map<string, number>();
  for (const tool of extraTools) {
    const label = groupOf(tool.name).label;
    groups.set(label, (groups.get(label) ?? 0) + 1);
  }
  const payload = JSON.stringify(
    extraTools.map((tool) => toIPUToolSchema(tool as unknown as Parameters<typeof toIPUToolSchema>[0])),
    null,
    2,
  );
  // 围栏必须比 JSON 里最长的反引号串更长，否则工具描述里的 ``` 会提前闭合围栏。
  const fence = selectFence(payload);
  return [
    "这些工具不在 tools 字段里（避免破坏缓存），按下面的格式调用，结果会以 [工具结果：…] 回灌：",
    "",
    "```tool",
    '{"name":"工具名","arguments":{...}}',
    "```",
    "",
    [...groups].map(([label, count]) => `- ${label}（${count}）`).join("\n"),
    "",
    `${fence}json`,
    payload,
    fence,
  ].join("\n");
}

/** 按锚点切成五块；切不出五块说明文档结构被破坏，直接报错。 */
export function splitMessages(markdown: string): string[] {
  const anchorPattern = /<!--_msg_(\d+)_-->/g;
  const matches = [...markdown.matchAll(anchorPattern)];
  if (matches.length !== 5) throw new Error(`经验文档锚点数异常: ${matches.length}（应为 5）`);
  return matches.map((match, index) => {
    const start = match.index + match[0].length;
    const end = index + 1 < matches.length ? matches[index + 1].index : markdown.length;
    return markdown.slice(start, end).replace(/^\n+/, "").replace(/\n+$/, "");
  });
}

/**
 * 把整份文档拆成"工具通道 + 五块消息"。
 *
 * 工具定义在请求里是顶层 `tools` 字段，位置在 messages 之前，所以文档里也画在最前面；
 * 没有工具时没有这一段。
 */
export function splitDocument(markdown: string): { toolsText: string; messagesMarkdown: string } {
  if (!markdown.startsWith(TOOL_CHANNEL_ANCHOR)) return { toolsText: "", messagesMarkdown: markdown };
  const messageStart = markdown.indexOf(anchorOf(0));
  if (messageStart === -1) throw new Error("工具通道后面缺少消息锚点");
  return {
    toolsText: markdown.slice(TOOL_CHANNEL_ANCHOR.length, messageStart).trim(),
    messagesMarkdown: markdown.slice(messageStart),
  };
}
