/**
 * openai 兼容 ipu：直接用 fetch 调 /chat/completions，不引 SDK。
 *
 * 同时支持两种调用：纯文本（摘要）与原生工具调用（对话）。
 * 错误信息保留状态码与响应片段，但不回显 apiKey。
 */

import type { IPU, IPUMessage, IPURequest, IPUToolCall, IPUToolRequest, IPUToolResult, IPUUsage } from "../../ipu/ipu.ts";
import { normalizeFinishReason } from "../../ipu/ipu.ts";
import { filePlaceholder, partsOf } from "../../ipu/parts.ts";
import { readCompletionStream } from "../../weaver/stream-normalize.ts";
import { classifyError } from "../../common/errors.ts";
import { createVideoResolver } from "./video-upload.ts";

export interface openaiIPUOptions {
  /** 例如 https://api.deepseek.com/v1 */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 供应商名（仅诊断用）；思考参数由 thinkingMode 决定，不在这里按名字分支。 */
  provider?: string;
  /** 思考参数映射：none / toggle / enable / split。由模型配置提供。 */
  thinkingMode?: "none" | "toggle" | "enable" | "split" | "effort";
  /** 是否开启思考，默认 true（与参考实现一致）。 */
  thinkingEnabled?: boolean;
  reasoningEffort?: string;
  /** 模型是否允许关闭思考（M4 / M3.1-Flash 不允许，传 disabled 会 400）。 */
  thinkingCanDisable?: boolean;
  /** 服务端内置工具（如 web_search）；openai Chat 不支持，忽略。 */
  serverTools?: string[];
  temperature?: number;
  maxTokens?: number;
  /** 测试注入点；默认用全局 fetch。 */
  fetchImpl?: typeof fetch;
  /** 单次请求超时；默认 120 秒。没有它，一个卡住的连接会让整轮对话永久挂着。 */
  timeoutMilliseconds?: number;
  /** 可重试错误（网络/429/5xx）的重试次数；默认 2。 */
  retryAttempts?: number;
  /** 流式请求是否让供应商返回 usage；默认 true。 */
  includeUsage?: boolean;
  /** 模型是否支持前缀续写（DeepSeek beta）；由模型能力配置决定。 */
  prefixCompletion?: boolean;
  /** 模型是否支持 FIM（DeepSeek beta）。 */
  fim?: boolean;
}

interface CompletionPayload {
  choices?: Array<{
    finish_reason?: string | null;
    text?: string | null;
    message?: {
      content?: string | null;
      reasoning_content?: string | null;
      tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
    };
  }>;
  usage?: WireUsage;
}

interface WireUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_cache_hit_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  completion_tokens_details?: { reasoning_tokens?: number };
}

function toUsage(raw: WireUsage | undefined): IPUUsage | undefined {
  if (!raw || typeof raw.prompt_tokens !== "number" || typeof raw.completion_tokens !== "number") return undefined;
  return {
    inputTokens: raw.prompt_tokens,
    outputTokens: raw.completion_tokens,
    ...(typeof raw.total_tokens === "number" ? { totalTokens: raw.total_tokens } : {}),
    ...(typeof raw.prompt_cache_hit_tokens === "number"
      ? { cachedInputTokens: raw.prompt_cache_hit_tokens }
      : typeof raw.prompt_tokens_details?.cached_tokens === "number"
        ? { cachedInputTokens: raw.prompt_tokens_details.cached_tokens }
        : {}),
    ...(typeof raw.completion_tokens_details?.reasoning_tokens === "number"
      ? { reasoningTokens: raw.completion_tokens_details.reasoning_tokens }
      : {}),
  };
}

function buildMessages(request: IPURequest): readonly IPUMessage[] {
  if (request.messages && request.messages.length > 0) return request.messages;
  if (request.prompt === undefined) throw new Error("ipu 请求必须提供 prompt 或 messages");
  return [{ role: "user", content: request.prompt }];
}

async function toWireMessage(message: IPUMessage, resolveVideo: (url: string) => Promise<string>): Promise<Record<string, unknown>> {
  if (message.role === "tool") return { role: "tool", content: message.content, tool_call_id: message.toolCallId };
  if (message.role === "user") {
    const parts = partsOf(message);
    if (parts.some((part) => part.type !== "text")) {
      const content: Array<Record<string, unknown>> = [];
      for (const part of parts) {
        if (part.type === "text") {
          if (part.text.length > 0) content.push({ type: "text", text: part.text });
        } else if (part.type === "image") {
          content.push({
            type: "image_url",
            image_url: {
              url: part.url,
              detail: part.detail ?? "high",
              ...(part.maxLongSidePixel ? { max_long_side_pixel: part.maxLongSidePixel } : {}),
            },
          });
        } else if (part.type === "video") {
          content.push({
            type: "video_url",
            video_url: {
              url: await resolveVideo(part.url),
              ...(part.detail ? { detail: part.detail } : {}),
              ...(part.fps !== undefined ? { fps: part.fps } : {}),
            },
          });
        } else {
          content.push({ type: "text", text: filePlaceholder(part) });
        }
      }
      return { role: "user", content };
    }
  }
  if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
    return {
      role: "assistant",
      content: message.content,
      ...(message.reasoningContent !== undefined ? { reasoning_content: message.reasoningContent } : {}),
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      })),
    };
  }
  if (message.role === "assistant" && message.prefix === true) {
    return { role: "assistant", content: message.content, prefix: true };
  }
  return { role: message.role, content: message.content };
}

export function createopenaiIPU(options: openaiIPUOptions): IPU {
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = `${options.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const betaOrigin = options.baseUrl.replace(/\/+$/, "").replace(/\/v\d+$/, "");
  const prefixEndpoint = `${betaOrigin}/beta/chat/completions`;
  const fimEndpoint = `${betaOrigin}/beta/completions`;

  const timeoutMilliseconds = options.timeoutMilliseconds ?? 120_000;
  const retryAttempts = options.retryAttempts ?? 2;
  const resolveVideo = createVideoResolver({
    baseUrl: options.baseUrl,
    apiKey: options.apiKey,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  function retryableStatus(status: number): boolean {
    return status === 429 || status >= 500;
  }

  async function sleep(milliseconds: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  async function post(
    body: Record<string, unknown>,
    external?: AbortSignal,
    target = endpoint,
  ): Promise<CompletionPayload> {
    for (let attempt = 0; ; attempt += 1) {
      let response: Response;
      try {
        response = await fetchImpl(target, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${options.apiKey}` },
          body: JSON.stringify(body),
          signal: external
            ? AbortSignal.any([AbortSignal.timeout(timeoutMilliseconds), external])
            : AbortSignal.timeout(timeoutMilliseconds),
        });
      } catch (error) {
        const name = (error as { name?: string }).name ?? "";
        const failure =
          name === "TimeoutError" || name === "AbortError"
            ? new Error(`ipu 请求超时（${timeoutMilliseconds}ms）：模型没有在预期时间内返回`)
            : (error as Error);
        if (attempt < retryAttempts && (name === "TimeoutError" || name === "AbortError" || classifyError(failure).retryable)) {
          await sleep(300 * 2 ** attempt);
          continue;
        }
        throw failure;
      }
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 300);
        const failure = new Error(`ipu 调用失败（${response.status}）：${detail}`);
        if (attempt < retryAttempts && retryableStatus(response.status)) {
          await sleep(300 * 2 ** attempt);
          continue;
        }
        throw failure;
      }
      return (await response.json()) as CompletionPayload;
    }
  }

  /** 流式请求：返回组装好的消息，正文增量边收边回调。 */
  async function postStream(
    body: Record<string, unknown>,
    onDelta: (delta: string) => void,
    onReasoning?: (delta: string) => void,
    external?: AbortSignal,
  ) {
    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${options.apiKey}` },
        body: JSON.stringify({
          ...body,
          stream: true,
          ...(options.includeUsage === false ? {} : { stream_options: { include_usage: true } }),
        }),
        signal: external
          ? AbortSignal.any([AbortSignal.timeout(timeoutMilliseconds), external])
          : AbortSignal.timeout(timeoutMilliseconds),
      });
    } catch (error) {
      const name = (error as { name?: string }).name ?? "";
      if (name === "TimeoutError" || name === "AbortError") {
        throw new Error(`ipu 请求超时（${timeoutMilliseconds}ms）：模型没有在预期时间内返回`);
      }
      throw error;
    }
    if (!response.ok || !response.body) {
      const detail = (await response.text().catch(() => "")).slice(0, 300);
      throw new Error(`ipu 调用失败（${response.status}）：${detail}`);
    }
    return readCompletionStream(response.body, onDelta, onReasoning);
  }

  function baseBody(): Record<string, unknown> {
    const body: Record<string, unknown> = { model: options.model, stream: false };
    if (options.thinkingMode === "toggle") {
      body.thinking = { type: options.thinkingEnabled === false ? "disabled" : "enabled" };
      if (options.reasoningEffort) body.reasoning_effort = options.reasoningEffort;
    }
    if (options.thinkingMode === "enable" && options.thinkingEnabled !== false) {
      body.enable_thinking = true;
    }
    if (options.thinkingMode === "split") {
      body.reasoning_split = true;
      if (options.thinkingEnabled === false) body.thinking = { type: "disabled" };
    }
    if (options.thinkingMode === "effort") {
      body.reasoning_split = true;
      body.reasoning_effort = options.reasoningEffort ?? "max";
      // 只有明确允许关思考的模型才发 disabled；M4 / M3.1-Flash 传了会 400。
      if (options.thinkingEnabled === false && options.thinkingCanDisable === true) {
        body.thinking = { type: "disabled" };
      }
    }
    if (options.temperature !== undefined) body.temperature = options.temperature;
    if (options.maxTokens !== undefined) {
      // MiniMax 的思考 token 计入输出上限，新接入推荐 max_completion_tokens。
      if (options.thinkingMode === "effort") body.max_completion_tokens = options.maxTokens;
      else body.max_tokens = options.maxTokens;
    }
    return body;
  }

  return {
    async complete(request: IPURequest, signal?: AbortSignal): Promise<string> {
      const payload = await post({
        ...baseBody(),
        ...(request.responseFormat === "json" ? { response_format: { type: "json_object" } } : {}),
        messages: await Promise.all(buildMessages(request).map((message) => toWireMessage(message, resolveVideo))),
      }, signal);
      const content = payload.choices?.[0]?.message?.content;
      if (typeof content !== "string" || content.trim().length === 0) throw new Error("ipu 返回空内容");
      return content;
    },
    async completeWithTools(request: IPUToolRequest, signal?: AbortSignal): Promise<IPUToolResult> {
      const payload = await post({
        ...baseBody(),
        messages: await Promise.all(request.messages.map((message) => toWireMessage(message, resolveVideo))),
        tools: request.tools.map((tool) => ({
          type: "function",
          function: { name: tool.name, description: tool.description, parameters: tool.parameters },
        })),
        tool_choice: "auto",
      }, signal);
      const message = payload.choices?.[0]?.message;
      const toolCalls: IPUToolCall[] = (message?.tool_calls ?? []).map((call, index) => ({
        id: call.id ?? `call-${index + 1}`,
        name: call.function?.name ?? "",
        arguments: call.function?.arguments ?? "{}",
      }));
    return {
      content: message?.content ?? "",
      reasoning: message?.reasoning_content ?? "",
      toolCalls,
      ...(toUsage(payload.usage) ? { usage: toUsage(payload.usage) } : {}),
      finishReason: normalizeFinishReason(
        payload.choices?.[0]?.finish_reason ?? (toolCalls.length > 0 ? "tool_calls" : "stop"),
      ),
    };
    },
    async streamText(request: IPURequest, onDelta: (delta: string) => void, onReasoning?: (delta: string) => void, signal?: AbortSignal): Promise<string> {
      const assembled = await postStream({
        ...baseBody(),
        ...(request.responseFormat === "json" ? { response_format: { type: "json_object" } } : {}),
        messages: await Promise.all(buildMessages(request).map((message) => toWireMessage(message, resolveVideo))),
      }, onDelta, onReasoning, signal);
      const content = assembled.content;
      if (content.trim().length === 0) throw new Error("ipu 返回空内容");
      return content;
    },
    async streamTools(request: IPUToolRequest, onDelta: (delta: string) => void, onReasoning?: (delta: string) => void, signal?: AbortSignal): Promise<IPUToolResult> {
      const assembled = await postStream(
        {
          ...baseBody(),
          messages: await Promise.all(request.messages.map((message) => toWireMessage(message, resolveVideo))),
          tools: request.tools.map((tool) => ({
            type: "function",
            function: { name: tool.name, description: tool.description, parameters: tool.parameters },
          })),
          tool_choice: "auto",
        },
        onDelta,
        onReasoning,
        signal,
      );
    return {
      content: assembled.content,
      reasoning: assembled.reasoning,
      toolCalls: assembled.toolCalls,
      finishReason: normalizeFinishReason(
        assembled.finishReason ?? (assembled.toolCalls.length > 0 ? "tool_calls" : "stop"),
      ),
      ...(assembled.usage ? { usage: assembled.usage } : {}),
    };
    },
    async completePrefix(request, signal) {
      if (options.prefixCompletion !== true) throw new Error("当前模型未声明支持前缀续写");
      if (request.prefix.length === 0) throw new Error("前缀不能为空");
      const messages = request.messages.map((message) => ({ ...message }));
      // 前缀放在最后一条 assistant 消息里；已有就覆盖，没有就补。
      const last = messages[messages.length - 1];
      if (last && last.role === "assistant") {
        last.content = request.prefix;
        last.prefix = true;
      } else {
        messages.push({ role: "assistant", content: request.prefix, prefix: true });
      }
      const payload = await post(
        {
          // 前缀续写 beta 不接受思考参数（带了会忽略前缀），只发最小对话字段。
          model: options.model,
          messages: await Promise.all(messages.map((message) => toWireMessage(message, resolveVideo))),
          stream: false,
          ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
          ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        },
        signal,
        prefixEndpoint,
      );
      const content = payload.choices?.[0]?.message?.content;
      if (typeof content !== "string" || content.length === 0) throw new Error("前缀续写返回空内容");
      return content;
    },
    async fim(request, signal) {
      if (options.fim !== true) throw new Error("当前模型未声明支持 FIM");
      if (request.prefix.trim().length === 0) throw new Error("FIM 的 prefix 不能为空");
      const payload = await post(
        {
          model: options.model,
          prompt: request.prefix,
          ...(request.suffix !== undefined ? { suffix: request.suffix } : {}),
          max_tokens: request.maxTokens ?? options.maxTokens ?? 256,
          stream: false,
        },
        signal,
        fimEndpoint,
      );
      const text = payload.choices?.[0]?.text;
      if (typeof text !== "string" || text.length === 0) throw new Error("FIM 返回空内容");
      return text;
    },
  };
}
