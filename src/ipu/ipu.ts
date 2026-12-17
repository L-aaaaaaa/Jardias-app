/**
 * 智能基元（ipu）：模型调用接口。
 *
 * 两种调用形态：
 *   - `complete`：单段文本进出，用于摘要提炼这类"把一段文字压短"的任务；
 *   - `completeWithTools`：原生工具调用（openai 兼容 tools / tool_calls），
 *     供对话使用。**不支持就退回提示词协议**，由工具循环判断。
 */

export interface IPUMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** 统一消息片段；有它时适配器优先按 parts 投影，content/images/videos 只留作兼容。 */
  parts?: IPUMessagePart[];
  /** 用户消息可携带图片 data URL；历史本身只存附件引用。 */
  images?: string[];
  /** 图片清晰度（MiniMax: low/default/high）。 */
  imageDetail?: "low" | "default" | "high";
  /** 图片长边像素上限（MiniMax: max_long_side_pixel）。 */
  imageMaxLongSidePixel?: number;
  /** 用户消息可携带视频 URL/data URL/mm_file://。 */
  videos?: string[];
  /** 视频清晰度（MiniMax: low/default/high）。 */
  videoDetail?: "low" | "default" | "high";
  /** 视频抽帧率，0.2–5。 */
  videoFps?: number;
  /** role=tool 时必填：对应哪一次工具调用。 */
  toolCallId?: string;
  /** role=assistant 时可能有：这一轮模型发起的工具调用。 */
  toolCalls?: IPUToolCall[];
  /** role=assistant 时的 reasoning_content：思考模型要求把它原样回传。 */
  reasoningContent?: string;
  /** DeepSeek beta 前缀续写：最后一条 assistant 消息上的 prefix=true。 */
  prefix?: boolean;
  /** Anthropic 协议下 thinking 块的 signature；回传思考块时必须带上。 */
  thinkingSignature?: string;
}

export type IPUMessagePart =
  | { type: "text"; text: string }
  | { type: "image"; url: string; detail?: "low" | "default" | "high"; maxLongSidePixel?: number }
  | { type: "video"; url: string; detail?: "low" | "default" | "high"; fps?: number }
  | { type: "file"; url?: string; mime?: string; name?: string };

export interface IPUToolCall {
  id: string;
  name: string;
  /** 原始 JSON 字符串，由调用方解析。 */
  arguments: string;
}

/** 供应商返回的真实 token 用量；没有 usage 的旧接口可以省略。 */
export interface IPUUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
}

export interface IPUToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface IPUToolResult {
  content: string;
  /** 思考过程（DeepSeek reasoning_content）；没有就是空串。 */
  reasoning?: string;
  /** Anthropic thinking 块的 signature；下一轮回传时使用。 */
  thinkingSignature?: string;
  toolCalls: IPUToolCall[];
  /** 服务端工具（web_search）发起的搜索；没有就是空数组。 */
  serverSearches?: IPUServerSearch[];
  /** 真实 usage；供应商未返回时为 undefined。 */
  usage?: IPUUsage;
  /** 统一结束原因；供应商未返回或无法识别时为 unknown。 */
  finishReason?: IPUFinishReason;
}

export type IPUFinishReason = "stop" | "length" | "tool_calls" | "content_filter" | "unknown";

export function normalizeFinishReason(value: unknown): IPUFinishReason {
  const text = String(value ?? "").toLowerCase();
  if (text === "stop" || text === "end_turn" || text === "completed") return "stop";
  if (text === "length" || text === "max_tokens" || text === "max_output_tokens" || text === "incomplete") return "length";
  if (text === "tool_calls" || text === "tool_use" || text === "function_call") return "tool_calls";
  if (text === "content_filter" || text === "content_filtered") return "content_filter";
  return "unknown";
}

export interface IPUSearchResult {
  title?: string;
  url?: string;
  snippet?: string;
}

/** 服务端搜索：模型在供应商侧自动检索，客户端只拿到检索词与结果。 */
export interface IPUServerSearch {
  query: string;
  results: IPUSearchResult[];
}

export interface IPURequest {
  /** 调用用途：如 "chat" / "distill_history" / "distill_topic"。 */
  purpose: string;
  prompt?: string;
  /**
   * 只读：角色上下文只能由 `createContextFrame()` 从经验文档渲染出来。
   * 想追加本轮过程消息请用 `frame.withEntries()`，不要在这里新造数组。
   */
  messages?: readonly IPUMessage[];
  /** 原生 JSON 输出（供应商支持时）；不支持时由调用方决定提示词兜底。 */
  responseFormat?: "json";
}

export interface IPUToolRequest {
  purpose: string;
  messages: readonly IPUMessage[];
  tools: IPUToolSchema[];
}

export interface IPUPrefixRequest {
  purpose: string;
  messages: readonly IPUMessage[];
  /** 最后一条 assistant 消息的正文从这里继续。 */
  prefix: string;
}

export interface IPUFimRequest {
  purpose: string;
  prefix: string;
  suffix?: string;
  maxTokens?: number;
}

export interface IPU {
  /** 供应商服务端内置工具（如 web_search）；有它时宿主不再暴露同名本地工具。 */
  serverTools?: string[];
  complete(request: IPURequest, signal?: AbortSignal): Promise<string>;
  /** 只估算输入 token、不生成正文；服务商提供计数接口时实现。 */
  countTokens?(request: IPURequest, signal?: AbortSignal): Promise<number>;
  /** 有原生工具调用能力就实现它；没有就省略，工具循环会退回提示词协议。 */
  completeWithTools?(request: IPUToolRequest, signal?: AbortSignal): Promise<IPUToolResult>;
  /** 流式纯文本：每段增量回调一次，返回完整文本。 */
  streamText?(request: IPURequest, onDelta: (delta: string) => void, onReasoning?: (delta: string) => void, signal?: AbortSignal): Promise<string>;
  /** 流式工具调用：边收边回调正文增量，最后返回完整结果（含 tool_calls）。 */
  streamTools?(request: IPUToolRequest, onDelta: (delta: string) => void, onReasoning?: (delta: string) => void, signal?: AbortSignal): Promise<IPUToolResult>;
  /** 前缀续写（DeepSeek beta）：模型从给定前缀继续写。 */
  completePrefix?(request: IPUPrefixRequest, signal?: AbortSignal): Promise<string>;
  /** FIM（DeepSeek beta）：给定前后文补中间。 */
  fim?(request: IPUFimRequest, signal?: AbortSignal): Promise<string>;
}
