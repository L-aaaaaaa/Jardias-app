/**
 * 历史消息形状。`history.json` 只增不减。
 *
 * 对齐参考实现：持久化字段是 `content`（内部仍叫 text），
 * assistant 可带 `tool_calls`，tool 带 `tool_call_id` 与 `name`，
 * 另有 `system_trigger` 这种机器触发的消息（不渲染进块 1）。
 */

export type MessageRole = "user" | "assistant" | "tool" | "system_trigger";

export interface HistoryToolCall {
  id: string;
  name: string;
  /** 原始 JSON 字符串，按参考实现原样保存。 */
  arguments: string;
}

/** 供应商服务端搜索（web_search）的结果，历史里存一份用于刷新后回看。 */
export interface HistoryServerSearch {
  query: string;
  results: Array<{ title?: string; url?: string; snippet?: string }>;
}

export interface MessageUsage {
  inputIcp: number;
  reasoningIcp: number;
  answerIcp: number;
  totalIcp: number;
  /** 真实 token 用量（供应商返回时记录；旧历史没有）。 */
  inputTokens?: number;
  /** 最后一次模型请求的输入 token：真实上下文规模（累计 inputTokens 会把历史重复计算）。 */
  contextTokens?: number;
  /** 最后一次请求命中缓存的部分（contextTokens 的子集）。 */
  cachedContextTokens?: number;
  /** 本轮请求的上下文指纹（经验文档各块 hash 的合并值），用于和 call.jsonl 对账。 */
  contextHash?: string;
  outputTokens?: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
  /** 缓存命中的输入智点，供后续按价格折算。 */
  cachedInputIcp?: number;
  /** 供应商货币计价的估算费用；只有配置了 pricing 的模型才有。 */
  costUsd?: number;
}

/** 外部资料库中的附件引用；历史里只存元信息，不存 base64。 */
export interface MessageAttachment {
  id: string;
  mime: string;
  bytes: number;
  name?: string;
  kind?: "image" | "video" | "file";
}

export interface HistoryMessage {
  /** 自增编号，从 0 开始，永不重复使用。 */
  id: number;
  role: MessageRole;
  text: string;
  /** 只进模型上下文、不在聊天界面显示（例如审批决定的回执）。 */
  hidden?: boolean;
  /** YYYY-MM-DD HH:MM:SS */
  time: string;
  /** 消息来源标识，例如 "DSH"；直接用户消息没有。 */
  source?: string;
  /** 投递元数据：这条消息经过了几次角色间传递。不是处理状态。 */
  hop?: number;
  /** 可选的投递幂等标识；用于跨角色消息在重启恢复时避免重复投递。 */
  deliveryId?: string;
  /** role=assistant 时可能有：这一轮发起的工具调用。 */
  toolCalls?: HistoryToolCall[];
  /** role=tool 时必填：对应哪一次调用。 */
  toolCallId?: string;
  /** role=tool 时必填：工具名。 */
  toolName?: string;
  /** role=assistant 时可能有：这一轮的推理过程。 */
  reasoning?: string;
  attachments?: MessageAttachment[];
  /** role=assistant 时可能有：这一轮的分项智点。 */
  usage?: MessageUsage;
  /** role=assistant 时可能有：这一轮供应商服务端发起的检索。 */
  serverSearches?: HistoryServerSearch[];
}
