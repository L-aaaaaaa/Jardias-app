/**
 * openai Responses 协议适配（MiniMax 支持服务端 web_search 的两条路径之一）。
 *
 * 与 Chat Completions 的差异：
 *   - 历史是 `input` 条目数组，工具调用/结果是 `function_call` / `function_call_output`；
 *   - 思考是独立的 `reasoning` 项，正文是 `message.output_text`；
 *   - 用量在 `input_tokens_details.cached_tokens` 与 `output_tokens_details.reasoning_tokens`。
 */

import type {
  IPU,
  IPUMessage,
  IPURequest,
  IPUSearchResult,
  IPUServerSearch,
  IPUToolCall,
  IPUToolRequest,
  IPUToolResult,
  IPUUsage,
} from "../../ipu/ipu.ts";
import { normalizeFinishReason } from "../../ipu/ipu.ts";
import { classifyError } from "../../common/errors.ts";
import { filePlaceholder, partsOf } from "../../ipu/parts.ts";
import { readSseEvents } from "./sse.ts";
import { createVideoResolver } from "./video-upload.ts";

export interface openaiResponsesIPUOptions {
  /** 例如 https://api.minimax.cn/v1 或 https://api.minimax.cn（两者都能拼出 /responses）。 */
  baseUrl: string;
  apiKey: string;
  model: string;
  provider?: string;
  thinkingMode?: "none" | "toggle" | "enable" | "split" | "effort";
  thinkingEnabled?: boolean;
  thinkingCanDisable?: boolean;
  reasoningEffort?: string;
  maxTokens?: number;
  temperature?: number;
  /** 服务端内置工具：声明 web_search 后模型在一次请求内自动检索。 */
  serverTools?: string[];
  fetchImpl?: typeof fetch;
  timeoutMilliseconds?: number;
  retryAttempts?: number;
}

type InputItem = Record<string, unknown>;

interface WireUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  input_tokens_details?: { cached_tokens?: number };
  output_tokens_details?: { reasoning_tokens?: number };
}

interface WireItem {
  type?: string;
  id?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  action?: { type?: string; query?: string };
  content?: Array<{
    type?: string;
    text?: string;
    annotations?: Array<{ type?: string; url?: string; title?: string }>;
  }>;
  summary?: Array<{ type?: string; text?: string }>;
}

interface WireResponse {
  output?: WireItem[];
  output_text?: string | null;
  usage?: WireUsage;
  status?: string;
  error?: { code?: string; message?: string } | null;
  incomplete_details?: { reason?: string } | null;
}

export function responsesEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return trimmed.endsWith("/v1") ? `${trimmed}/responses` : `${trimmed}/v1/responses`;
}

function toUsage(raw: WireUsage | undefined): IPUUsage | undefined {
  if (!raw || typeof raw.input_tokens !== "number" || typeof raw.output_tokens !== "number") return undefined;
  const cached = typeof raw.input_tokens_details?.cached_tokens === "number" ? raw.input_tokens_details.cached_tokens : 0;
  return {
    inputTokens: raw.input_tokens,
    outputTokens: raw.output_tokens,
    ...(typeof raw.total_tokens === "number" ? { totalTokens: raw.total_tokens } : {}),
    ...(cached > 0 ? { cachedInputTokens: cached } : {}),
    ...(typeof raw.output_tokens_details?.reasoning_tokens === "number"
      ? { reasoningTokens: raw.output_tokens_details.reasoning_tokens }
      : {}),
  };
}

function toInput(messages: readonly IPUMessage[]): { instructions: string | undefined; input: InputItem[] } {
  const instructions: string[] = [];
  const input: InputItem[] = [];
  for (const message of messages) {
    if (message.role === "system") {
      if (message.content.length > 0) instructions.push(message.content);
      continue;
    }
    if (message.role === "tool") {
      input.push({ type: "function_call_output", call_id: message.toolCallId ?? "", output: message.content });
      continue;
    }
    if (message.role === "assistant") {
      if (message.reasoningContent) {
        input.push({
          type: "reasoning",
          summary: [{ type: "summary_text", text: message.reasoningContent }],
        });
      }
      if (message.content.length > 0) {
        input.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: message.content }],
        });
      }
      for (const call of message.toolCalls ?? []) {
        input.push({ type: "function_call", call_id: call.id, name: call.name, arguments: call.arguments });
      }
      continue;
    }
    const parts: InputItem[] = [];
    for (const part of partsOf(message)) {
      if (part.type === "text") {
        if (part.text.length > 0) parts.push({ type: "input_text", text: part.text });
      } else if (part.type === "image") {
        parts.push({
          type: "input_image",
          image_url: {
            url: part.url,
            ...(part.detail ? { detail: part.detail } : {}),
            ...(part.maxLongSidePixel ? { max_long_side_pixel: part.maxLongSidePixel } : {}),
          },
        });
      } else if (part.type === "video") {
        parts.push({
          type: "input_video",
          video_url: {
            url: part.url,
            ...(part.detail ? { detail: part.detail } : {}),
            ...(part.fps !== undefined ? { fps: part.fps } : {}),
          },
        });
      } else {
        parts.push({ type: "input_text", text: filePlaceholder(part) });
      }
    }
    input.push({ type: "message", role: "user", content: parts.length > 0 ? parts : " " });
  }
  return { instructions: instructions.length > 0 ? instructions.join("\n\n") : undefined, input };
}

export function createopenaiResponsesIPU(options: openaiResponsesIPUOptions): IPU {
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = responsesEndpoint(options.baseUrl);
  const timeoutMilliseconds = options.timeoutMilliseconds ?? 120_000;
  const retryAttempts = options.retryAttempts ?? 2;
  const resolveVideo = createVideoResolver({
    baseUrl: options.baseUrl,
    apiKey: options.apiKey,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  function reasoningField(): Record<string, unknown> {
    if (options.thinkingCanDisable === true && options.thinkingEnabled === false) return { reasoning: { effort: "none" } };
    if (options.thinkingMode === "effort") return { reasoning: { effort: options.reasoningEffort ?? "max" } };
    if (options.thinkingMode === "enable" && options.thinkingEnabled !== false) return { reasoning: { effort: options.reasoningEffort ?? "max" } };
    return {};
  }

  function buildBody(request: IPURequest | IPUToolRequest, tools: boolean, stream: boolean): Record<string, unknown> {
    const fallback: readonly IPUMessage[] = "prompt" in request ? [{ role: "user", content: request.prompt ?? "" }] : [];
    const { instructions, input } = toInput(request.messages ?? fallback);
    const toolDefs = tools && "tools" in request
      ? request.tools.map((tool) => ({
          type: "function",
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        }))
      : [];
    const functionNames = new Set(toolDefs.map((tool) => tool.name));
    const serverToolDefs = tools
      ? (options.serverTools ?? [])
          .filter((name) => name === "web_search" && !functionNames.has(name))
          .map(() => ({ type: "web_search" }))
      : [];
    return {
      model: options.model,
      ...(instructions ? { instructions } : {}),
      input,
      ...(toolDefs.length + serverToolDefs.length > 0
        ? { tools: [...toolDefs, ...serverToolDefs], tool_choice: "auto" }
        : {}),
      ...(options.maxTokens !== undefined ? { max_output_tokens: options.maxTokens } : {}),
      ...reasoningField(),
      ...(stream ? { stream: true } : {}),
      ...("responseFormat" in request && request.responseFormat === "json"
        ? { text: { format: { type: "json_object" } } }
        : {}),
    };
  }

  async function prepareVideos(request: IPURequest | IPUToolRequest): Promise<IPUMessage[]> {
    const messages: readonly IPUMessage[] =
      request.messages ?? ("prompt" in request ? [{ role: "user", content: request.prompt ?? "" }] : []);
    const prepared: IPUMessage[] = [];
    for (const message of messages) {
      if (!message.videos || message.videos.length === 0) {
        prepared.push(message);
        continue;
      }
      prepared.push({ ...message, videos: await Promise.all(message.videos.map((url) => resolveVideo(url))) });
    }
    return prepared;
  }

  async function post(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    for (let attempt = 0; ; attempt += 1) {
      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${options.apiKey}` },
          body: JSON.stringify(body),
          signal: signal
            ? AbortSignal.any([AbortSignal.timeout(timeoutMilliseconds), signal])
            : AbortSignal.timeout(timeoutMilliseconds),
        });
      } catch (error) {
        const name = (error as { name?: string }).name ?? "";
        const failure =
          name === "TimeoutError" || name === "AbortError"
            ? new Error(`ipu 请求超时（${timeoutMilliseconds}ms）：模型没有在预期时间内返回`)
            : (error as Error);
        if (attempt < retryAttempts && (name === "TimeoutError" || name === "AbortError" || classifyError(failure).retryable)) {
          await new Promise((resolve) => setTimeout(resolve, 300 * 2 ** attempt));
          continue;
        }
        throw failure;
      }
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 300);
        const failure = new Error(`ipu 调用失败（${response.status}）：${detail}`);
        if (attempt < retryAttempts && (response.status === 429 || response.status >= 500)) {
          await new Promise((resolve) => setTimeout(resolve, 300 * 2 ** attempt));
          continue;
        }
        throw failure;
      }
      return response;
    }
  }

  function resultOf(payload: WireResponse): IPUToolResult {
    let text = payload.output_text ?? "";
    let reasoning = "";
    const toolCalls: IPUToolCall[] = [];
    const searches: IPUServerSearch[] = [];
    const pushCitation = (annotation: { title?: string; url?: string }): void => {
      const result: IPUSearchResult = {
        ...(annotation.title ? { title: annotation.title } : {}),
        ...(annotation.url ? { url: annotation.url } : {}),
      };
      const last = searches[searches.length - 1];
      if (last) last.results.push(result);
      else searches.push({ query: "", results: [result] });
    };
    for (const item of payload.output ?? []) {
      if (item.type === "message") {
        const joined = (item.content ?? [])
          .filter((part) => part.type === "output_text")
          .map((part) => part.text ?? "")
          .join("");
        if (joined.length > 0 && text.length === 0) text = joined;
        for (const part of item.content ?? []) {
          for (const annotation of part.annotations ?? []) {
            if (annotation.type === "url_citation") pushCitation(annotation);
          }
        }
      } else if (item.type === "reasoning") {
        const joined = (item.content ?? []).map((part) => part.text ?? "").join("");
        reasoning += joined.length > 0 ? joined : (item.summary ?? []).map((part) => part.text ?? "").join("");
      } else if (item.type === "function_call") {
        toolCalls.push({
          id: item.call_id ?? item.id ?? `call-${toolCalls.length + 1}`,
          name: item.name ?? "",
          arguments: item.arguments ?? "{}",
        });
      } else if (item.type === "web_search_call") {
        searches.push({ query: item.action?.query ?? "", results: [] });
      }
    }
    return {
      content: text,
      reasoning,
      toolCalls,
      ...(searches.length > 0 ? { serverSearches: searches } : {}),
      ...(toUsage(payload.usage) ? { usage: toUsage(payload.usage) } : {}),
      finishReason: normalizeFinishReason(payload.status === "incomplete" ? "length" : "stop"),
    };
  }

  async function readStream(
    body: ReadableStream<Uint8Array>,
    onDelta: (delta: string) => void,
    onReasoning?: (delta: string) => void,
  ): Promise<IPUToolResult> {
    let text = "";
    let reasoning = "";
    let usage: IPUUsage | undefined;
    const calls = new Map<string, { id: string; name: string; arguments: string }>();
    const finishedCalls = new Map<string, { id: string; name: string; arguments: string }>();
    const searches: IPUServerSearch[] = [];

    for await (const event of readSseEvents(body)) {
      if (event.data === "[DONE]") break;
      let payload: {
        type?: string;
        delta?: string;
        item?: WireItem;
        item_id?: string;
        annotation?: { type?: string; url?: string; title?: string };
        response?: WireResponse;
        error?: { message?: string };
      };
      try {
        payload = JSON.parse(event.data) as typeof payload;
      } catch {
        continue;
      }
      const kind = payload.type ?? event.event;
      if (kind === "response.output_text.delta" && typeof payload.delta === "string") {
        text += payload.delta;
        onDelta(payload.delta);
      } else if (kind === "response.reasoning_text.delta" && typeof payload.delta === "string") {
        reasoning += payload.delta;
        onReasoning?.(payload.delta);
      } else if (kind === "response.output_item.added" && payload.item?.type === "function_call") {
        const key = payload.item.id ?? payload.item.call_id ?? `call-${calls.size + 1}`;
        calls.set(key, {
          id: payload.item.call_id ?? payload.item.id ?? key,
          name: payload.item.name ?? "",
          arguments: "",
        });
      } else if (kind === "response.function_call_arguments.delta") {
        const key = payload.item_id ?? "";
        const call = calls.get(key);
        if (call && typeof payload.delta === "string") call.arguments += payload.delta;
      } else if (kind === "response.output_item.done" && payload.item?.type === "function_call") {
        const key = payload.item.id ?? payload.item.call_id ?? "";
        const call = calls.get(key) ?? {
          id: payload.item.call_id ?? payload.item.id ?? key,
          name: payload.item.name ?? "",
          arguments: "",
        };
        finishedCalls.set(key, {
          ...call,
          name: payload.item.name ?? call.name,
          arguments: payload.item.arguments ?? call.arguments,
        });
      } else if (kind === "response.output_item.done" && payload.item?.type === "web_search_call") {
        searches.push({ query: payload.item.action?.query ?? "", results: [] });
      } else if (kind === "response.output_text.annotation.added" && payload.annotation) {
        if (payload.annotation.type === "url_citation") {
          const citation: IPUSearchResult = {
            ...(payload.annotation.title ? { title: payload.annotation.title } : {}),
            ...(payload.annotation.url ? { url: payload.annotation.url } : {}),
          };
          const last = searches[searches.length - 1];
          if (last) last.results.push(citation);
          else searches.push({ query: "", results: [citation] });
        }
      } else if (kind === "response.completed") {
        const next = toUsage(payload.response?.usage);
        if (next) usage = next;
      } else if (kind === "response.failed") {
        throw new Error(`ipu 调用失败：${payload.response?.error?.message ?? "response.failed"}`);
      } else if (kind === "error") {
        throw new Error(`ipu 调用失败（流式）：${payload.error?.message ?? event.data}`);
      }
    }

    const merged = new Map([...calls, ...finishedCalls]);
    return {
      content: text,
      reasoning,
      toolCalls: [...merged.values()]
        .filter((call) => call.name.length > 0)
        .map((call) => ({ id: call.id, name: call.name, arguments: call.arguments || "{}" })),
      ...(searches.length > 0 ? { serverSearches: searches } : {}),
      ...(usage ? { usage } : {}),
      finishReason: normalizeFinishReason("stop"),
    };
  }

  return {
    ...(options.serverTools && options.serverTools.length > 0 ? { serverTools: options.serverTools } : {}),
    async complete(request: IPURequest, signal?: AbortSignal): Promise<string> {
      const prepared = await prepareVideos(request);
      const response = await post(buildBody({ ...request, messages: prepared }, false, false), signal);
      const payload = (await response.json()) as WireResponse;
      const text = resultOf(payload).content;
      if (text.trim().length === 0) throw new Error("ipu 返回空内容");
      return text;
    },
    async countTokens(request: IPURequest, signal?: AbortSignal): Promise<number> {
      const prepared = await prepareVideos(request);
      const body = buildBody({ ...request, messages: prepared }, false, false);
      const countUrl = `${endpoint}/input_tokens`;
      const response = await fetchImpl(countUrl, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${options.apiKey}` },
        body: JSON.stringify({ model: body.model, input: body.input, ...(body.instructions ? { instructions: body.instructions } : {}) }),
        signal: signal
          ? AbortSignal.any([AbortSignal.timeout(timeoutMilliseconds), signal])
          : AbortSignal.timeout(timeoutMilliseconds),
      });
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 300);
        throw new Error(`token 估算失败（${response.status}）：${detail}`);
      }
      const payload = (await response.json()) as { input_tokens?: number };
      if (typeof payload.input_tokens !== "number") throw new Error("token 估算没有返回 input_tokens");
      return payload.input_tokens;
    },
    async completeWithTools(request: IPUToolRequest, signal?: AbortSignal): Promise<IPUToolResult> {
      const prepared = await prepareVideos(request);
      const response = await post(buildBody({ ...request, messages: prepared }, true, false), signal);
      return resultOf((await response.json()) as WireResponse);
    },
    async streamText(
      request: IPURequest,
      onDelta: (delta: string) => void,
      onReasoning?: (delta: string) => void,
      signal?: AbortSignal,
    ): Promise<string> {
      const prepared = await prepareVideos(request);
      const response = await post(buildBody({ ...request, messages: prepared }, false, true), signal);
      if (!response.body) throw new Error("ipu 流式响应没有可读流");
      const result = await readStream(response.body, onDelta, onReasoning);
      if (result.content.trim().length === 0) throw new Error("ipu 返回空内容");
      return result.content;
    },
    async streamTools(
      request: IPUToolRequest,
      onDelta: (delta: string) => void,
      onReasoning?: (delta: string) => void,
      signal?: AbortSignal,
    ): Promise<IPUToolResult> {
      const prepared = await prepareVideos(request);
      const response = await post(buildBody({ ...request, messages: prepared }, true, true), signal);
      if (!response.body) throw new Error("ipu 流式响应没有可读流");
      return readStream(response.body, onDelta, onReasoning);
    },
  };
}
