/**
 * 经验文档：上下文的唯一来源。
 *
 * 四块是内部结构，不是四个模块：
 *   块 0 系统提示词 / 块 1 历史（摘要区 + 原文区）/ 块 2 状态 / 块 3 本轮用户消息
 */

import type { HistoryMessage, HistoryToolCall, MessageRole } from "./message.ts";
import type { SummaryEntry } from "./summary.ts";
import type { IPUMessagePart } from "../ipu/ipu.ts";

/** 可渲染的对话行：历史消息与临时注入（回忆产物）共用。 */
export interface RenderedMessageInput {
  role: MessageRole;
  text: string;
  time: string;
  /** 外部代理/角色消息的来源标识；用户消息为空。 */
  source?: string;
  /** 这条消息带的附件引用；只渲染数量，不渲染内容。 */
  attachments?: Array<{ mime: string; name?: string }>;
  toolCalls?: HistoryToolCall[];
  toolCallId?: string;
  toolName?: string;
  /** 工具循环回传思考模型时必须原样带回的思考内容。 */
  reasoningContent?: string;
  /** 思考正文（上下文开关打开时才渲染进块 1）。 */
  reasoning?: string;
  /** Anthropic thinking 块的 signature：回传思考块时必须带上。 */
  thinkingSignature?: string;
  /** 工具带回的媒体（图片/视频）：文本行已经写清"是什么"，这里挂真正的字节。 */
  parts?: IPUMessagePart[];
}

/** 经验文档里的工具定义：只保留投影 tools 字段所需的字段。 */
export interface DocumentTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ExperienceDocument {
  /** 块 0：系统提示词。 */
  systemPrompt: string;
  /** 块 3：状态（消耗与异常）。 */
  state: string;
  /** 文首「# 常驻工具」：tools 请求字段由它投影。 */
  tools: DocumentTool[];
  /**
   * 临时加载的工具（load_tools 加载的长尾类别）。
   *
   * 它们**不进** `tools` 字段：字段在提示词最前面，加一个类别就会让整段消息缓存失效。
   * 定义单独成块 2「# 临时工具」，用文本 ```tool 协议调用；加载/卸载只影响这一块。
   */
  extraTools?: DocumentTool[];
  /** 块 1 时间线摘要：已过覆盖过滤，按时间升序。 */
  timeline: SummaryEntry[];
  /** 块 1 话题摘要。 */
  topics: SummaryEntry[];
  /** 块 1 文档摘要（占位）。 */
  documents: SummaryEntry[];
  /** 块 1 原文区：未被任何摘要覆盖的历史消息。 */
  recent: HistoryMessage[];
  /** 块 1 原文区末尾的临时注入：回忆产物，下一轮重渲染自然消失。 */
  transient: RenderedMessageInput[];
  /** 块 3：本轮用户消息，单条；无输入时为 null。 */
  userMessage: string | null;
  /**
   * 块 3 随正文一起发送的媒体片段（图片/视频）。
   *
   * 文档只能存文本，媒体字节不落盘；这里记录"这一轮带了哪些媒体、按什么顺序、什么参数"，
   * 由上下文帧把它挂回块 3 的 message.parts。有了它，块 3 的完整输入都在文档里可查。
   */
  userMedia?: IPUMessagePart[];
  /**
   * 块 1 历史里重放的媒体：按附件 id 挂回对应历史消息的附件行之后。
   *
   * 历史文本本身只记录“有几张/几段”；聊天层从资料库重投影活跃历史里的媒体后，
   * 由上下文帧把它们放回历史消息的位置，而不是伪造成当前用户输入。
   */
  historyMedia?: Array<{ attachmentId: string; part: IPUMessagePart }>;
  /**
 * 块 1（历史）的 append-only 前缀（持久化在宿主 runtime/<角色根目录名>/<角色>/cache/msg1-prefix.json）。
   *
   * 有值时块 1 直接用 `prefix`，不再从 `recent` 全量重渲染——这是缓存命中率的关键。
   * 只有摘要变化 / 用户编辑 / rollback 摘要 / 归档这类真正改变旧内容的事件才会触发全量重建。
   */
  msg1?: Msg1Snapshot;
  /** 本轮是否把 reasoning 渲染进模型上下文。 */
  reasoningInContext?: boolean;
}

/** 块 1 前缀的水位：上一轮已并入前缀的原文边界与摘要指纹。 */
export interface Msg1Watermark {
  /** 已并入前缀的最后一条历史消息 id；前缀里还没有消息时为 -1。 */
  lastMessageId: number;
  /** 前缀里包含的原文消息条数。 */
  recentCount: number;
  /** 摘要区（timeline+topics+documents）规范化 JSON 的 sha1，摘要一变就要重建。 */
  summaryHash: string;
  /** 该前缀是否包含 reasoning；开关变化时不能续接旧前缀。 */
  reasoningIncluded?: boolean;
}

/** 块 1 的 append-only 前缀快照。 */
export interface Msg1Snapshot {
  /** 上一轮实际发出的块 1 正文（含摘要区与原文区）。 */
  prefix: string;
  /** 原文区渲染结果（不含头部与占位），增量拼接时基于它续接。 */
  recentBody?: string;
  watermark: Msg1Watermark;
  /** 本轮是否为全量重建（归档/摘要变化/编辑/rollback 后）。 */
  rebuilt?: boolean;
  rebuiltAt?: string;
  rebuiltReason?: string;
}
