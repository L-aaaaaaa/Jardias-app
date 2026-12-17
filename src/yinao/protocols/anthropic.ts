/**
 * Anthropic Messages 协议适配（MiniMax 官方推荐路径）。
 *
 * 与 openai Chat 的差异都在这里消化，业务层只看 `ipu`：
 *   - system 提到顶层；连续 user 消息会合并（Anthropic 要求角色交替）；
 *   - 工具结果是 user 里的 `tool_result` 块，多个结果合并成一轮；
 *   - 思考是 `thinking` 块，带 signature；下一轮回传时原样带回；
 *   - `output_config.effort` 控制思考深度；M4 / M3.1-Flash 不能关思考。
 */

import type {
  IPU,
  IPUMessage,
  IPURequest,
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

export interface AnthropicIPUOptions {
  /** 例如 https://api.minimax.cn/anthropic（不要再带 /v1）。 */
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

type ContentBlock = Record<string, unknown>;

interface WireUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  output_tokens_details?: { thinking_tokens?: number };
}

interface WireMessage {
  content?: Array<{
    type?: string;
    text?: string;
    thinking?: string;
    signature?: string;
    id?: string;
    name?: string;
    input?: unknown;
    tool_use_id?: string;
    content?: unknown;
  }>;
  usage?: WireUsage;
  stop_reason?: string;
}

function serverSearchResults(raw: unknown): IPUServerSearch["results"] {
  if (!Array.isArray(raw)) return [];
  const results: IPUServerSearch["results"] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as { title?: unknown; url?: unknown; content?: unknown };
    results.push({
      ...(typeof record.title === "string" ? { title: record.title } : {}),
      ...(typeof record.url === "string" ? { url: record.url } : {}),
      ...(typeof record.content === "string" ? { snippet: record.content.slice(0, 500) } : {}),
    });
  }
  return results;
}

function declaredServerTools(names: string[] | undefined): ContentBlock[] {
  if (!names || names.length === 0) return [];
  return names
    .filter((name) => name === "web_search")
    .map(() => ({ type: "web_search_20250305", name: "web_search" }));
}

function toUsage(raw: WireUsage | undefined): IPUUsage | undefined {
  if (!raw || typeof raw.input_tokens !== "number" || typeof raw.output_tokens !== "number") return undefined;
  const cached = typeof raw.cache_read_input_tokens === "number" ? raw.cache_read_input_tokens : 0;
  const created = typeof raw.cache_creation_input_tokens === "number" ? raw.cache_creation_input_tokens : 0;
  return {
    inputTokens: raw.input_tokens + cached + created,
    outputTokens: raw.output_tokens,
    ...(cached > 0 ? { cachedInputTokens: cached } : {}),
    ...(typeof raw.output_tokens_details?.thinking_tokens === "number"
      ? { reasoningTokens: raw.output_tokens_details.thinking_tokens }
      : {}),
  };
}

function dataUrlOf(url: string): { mediaType: string; data: string } | undefined {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(url);
  if (!match) return undefined;
  return { mediaType: match[1], data: match[2].replace(/\s+/g, "") };
}

function mediaSource(url: string, extra: Record<string, unknown> = {}): ContentBlock {
  const inline = dataUrlOf(url);
  if (inline) return { type: "base64", media_type: inline.mediaType, data: inline.data, ...extra };
  return { type: "url", url, ...extra };
}

function parseToolInput(raw: string): unknown {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function toAnthropicConversation(messages: readonly IPUMessage[]): {
  system: string | undefined;
  messages: Array<{ role: "user" | "assistant"; content: ContentBlock[] }>;
} {
  const systemParts: string[] = [];
  const converted: Array<{ role: "user" | "assistant"; content: ContentBlock[] }> = [];
  const append = (role: "user" | "assistant", blocks: ContentBlock[]): void => {
    if (blocks.length === 0) return;
    const last = converted[converted.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else converted.push({ role, content: blocks });
  };

  for (const message of messages) {
    if (message.role === "system") {
      if (message.content.length > 0) systemParts.push(message.content);
      continue;
    }
    if (message.role === "tool") {
      append("user", [
        {
          type: "tool_result",
          tool_use_id: message.toolCallId ?? "",
          content: message.content,
        },
      ]);
      continue;
    }
    if (message.role === "assistant") {
      const blocks: ContentBlock[] = [];
      if (message.reasoningContent) {
        blocks.push({
          type: "thinking",
          thinking: message.reasoningContent,
          ...(message.thinkingSignature ? { signature: message.thinkingSignature } : {}),
        });
      }
      if (message.content.length > 0) blocks.push({ type: "text", text: message.content });
      for (const call of message.toolCalls ?? []) {
        blocks.push({ type: "tool_use", id: call.id, name: call.name, input: parseToolInput(call.arguments) });
      }
      append("assistant", blocks);
      continue;
    }
    const blocks: ContentBlock[] = [];
    for (const part of partsOf(message)) {
      if (part.type === "text") {
        if (part.text.length > 0) blocks.push({ type: "text", text: part.text });
      } else if (part.type === "image") {
        blocks.push({
          type: "image",
          source: mediaSource(part.url, {
            ...(part.detail ? { detail: part.detail } : {}),
            ...(part.maxLongSidePixel ? { max_long_side_pixel: part.maxLongSidePixel } : {}),
          }),
        });
      } else if (part.type === "video") {
        blocks.push({
          type: "video",
          source: mediaSource(part.url, {
            ...(part.detail ? { detail: part.detail } : {}),
            ...(part.fps !== undefined ? { fps: part.fps } : {}),
          }),
        });
      } else {
        blocks.push({ type: "text", text: filePlaceholder(part) });
      }
    }
    append("user", blocks);
  }

  return { system: systemParts.length > 0 ? systemParts.join("\n\n") : undefined, messages: converted };
}

export function createAnthropicIPU(options: AnthropicIPUOptions): IPU {
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = `${options.baseUrl.replace(/\/+$/, "")}/v1/messages`;
  const countEndpoint = `${endpoint}/count_tokens`;

  const timeoutMilliseconds = options.timeoutMilliseconds ?? 120_000;
  const retryAttempts = options.retryAttempts ?? 2;
  const resolveVideo = createVideoResolver({
    baseUrl: options.baseUrl,
    apiKey: options.apiKey,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  function thinkingField(): ContentBlock {
    if (options.thinkingCanDisable === false) return {};
    if (options.thinkingEnabled === false) return { thinking: { type: "disabled" } };
    if (options.thinkingMode === "effort" || options.thinkingMode === "enable") return { thinking: { type: "adaptive" } };
    return {};
  }

  interface Conversation {
    system: string | undefined;
    messages: Array<{ role: "user" | "assistant"; content: ContentBlock[] }>;
  }

  function bodyFromConversation(
    conversation: Conversation,
    toolSchemas: IPUToolRequest["tools"] | undefined,
    stream: boolean,
  ): ContentBlock {
    const toolDefs: ContentBlock[] = toolSchemas
      ? toolSchemas.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.parameters,
        }))
      : [];
    const functionNames = new Set(toolSchemas?.map((tool) => tool.name) ?? []);
    const serverToolNames = (options.serverTools ?? []).filter((name) => !functionNames.has(name));
    const allTools = [...toolDefs, ...declaredServerTools(serverToolNames)];
    return {
      model: options.model,
      max_tokens: options.maxTokens ?? 8192,
      ...(conversation.system ? { system: conversation.system } : {}),
      messages: conversation.messages,
      ...(allTools.length > 0 ? { tools: allTools, tool_choice: { type: "auto" } } : {}),
      ...thinkingField(),
      ...(options.thinkingMode === "effort" ? { output_config: { effort: options.reasoningEffort ?? "max" } } : {}),
      ...(stream ? { stream: true } : {}),
    };
  }

  function buildBody(request: IPURequest | IPUToolRequest, tools: boolean, stream: boolean): ContentBlock {
    const fallback: readonly IPUMessage[] = "prompt" in request ? [{ role: "user", content: request.prompt ?? "" }] : [];
    const conversation = toAnthropicConversation(request.messages ?? fallback);
    const toolSchemas = tools && "tools" in request ? request.tools : undefined;
    return bodyFromConversation(conversation, toolSchemas, stream);
  }

  async function prepareVideos(request: IPURequest | IPUToolRequest): Promise<IPUMessage[]> {
    const messages: readonly IPUMessage[] = request.messages ?? ("prompt" in request ? [{ role: "user", content: request.prompt ?? "" }] : []);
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

  async function post(body: ContentBlock, signal?: AbortSignal): Promise<Response> {
    for (let attempt = 0; ; attempt += 1) {
      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${options.apiKey}`,
            "anthropic-version": "2023-06-01",
          },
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

  function resultOf(payload: WireMessage): IPUToolResult {
    let text = "";
    let reasoning = "";
    let signature: string | undefined;
    const toolCalls: IPUToolCall[] = [];
    const searches: IPUServerSearch[] = [];
    const pendingSearches = new Map<string, string>();
    for (const block of payload.content ?? []) {
      if (block.type === "text") text += block.text ?? "";
      else if (block.type === "thinking") {
        reasoning += block.thinking ?? "";
        if (block.signature) signature = block.signature;
      } else if (block.type === "tool_use") {
        toolCalls.push({
          id: block.id ?? `call-${toolCalls.length + 1}`,
          name: block.name ?? "",
          arguments: JSON.stringify(block.input ?? {}),
        });
      } else if (block.type === "server_tool_use") {
        const input = block.input as { query?: unknown } | undefined;
        pendingSearches.set(block.id ?? "", typeof input?.query === "string" ? input.query : "");
      } else if (block.type === "web_search_tool_result") {
        searches.push({
          query: pendingSearches.get(block.tool_use_id ?? "") ?? "",
          results: serverSearchResults(block.content),
        });
      }
    }
    return {
      content: text,
      reasoning,
      toolCalls,
      ...(signature ? { thinkingSignature: signature } : {}),
      ...(searches.length > 0 ? { serverSearches: searches } : {}),
      ...(toUsage(payload.usage) ? { usage: toUsage(payload.usage) } : {}),
      finishReason: normalizeFinishReason(
        payload.stop_reason ?? (toolCalls.length > 0 ? "tool_use" : "end_turn"),
      ),
    };
  }

  async function readStream(
    body: ReadableStream<Uint8Array>,
    onDelta: (delta: string) => void,
    onReasoning?: (delta: string) => void,
  ): Promise<IPUToolResult & { pausedTurn?: boolean; assistantContent?: ContentBlock[] }> {
    let text = "";
    let reasoning = "";
    let signature: string | undefined;
    let usage: IPUUsage | undefined;
    const calls = new Map<number, { id: string; name: string; arguments: string; signature?: string }>();
    const searchCalls = new Map<number, { id: string; raw: string }>();
    const searches: IPUServerSearch[] = [];
    const searchQueries = new Map<string, string>();
    const rawBlocks = new Map<number, ContentBlock>();
    const rawInputs = new Map<number, string>();
    let stopReason: string | undefined;

    for await (const event of readSseEvents(body)) {
      if (event.data === "[DONE]") break;
      let payload: {
        type?: string;
        index?: number;
        delta?: { type?: string; text?: string; thinking?: string; partial_json?: string; signature?: string };
        content_block?: {
          type?: string;
          id?: string;
          name?: string;
          thinking?: string;
          signature?: string;
          tool_use_id?: string;
          content?: unknown;
        };
        message?: WireMessage & { usage?: WireUsage };
        usage?: WireUsage;
        error?: { message?: string; type?: string };
      };
      try {
        payload = JSON.parse(event.data) as typeof payload;
      } catch {
        continue;
      }
      const kind = payload.type ?? event.event;
      if (kind === "error") throw new Error(`ipu 调用失败（流式）：${payload.error?.message ?? event.data}`);
      if (kind === "message_start") {
        const next = toUsage(payload.message?.usage);
        if (next) usage = next;
        continue;
      }
      if (kind === "content_block_start") {
        const block = payload.content_block;
        if (block) rawBlocks.set(payload.index ?? 0, { ...(block as ContentBlock) });
        if (block?.type === "tool_use") {
          calls.set(payload.index ?? 0, {
            id: block.id ?? `call-${(payload.index ?? 0) + 1}`,
            name: block.name ?? "",
            arguments: "",
          });
        }
        if (block?.type === "thinking" && block.signature) signature = block.signature;
        if (block?.type === "server_tool_use") {
          searchCalls.set(payload.index ?? 0, { id: block.id ?? "", raw: "" });
        }
        if (block?.type === "web_search_tool_result") {
          searches.push({
            query: searchQueries.get(block.tool_use_id ?? "") ?? "",
            results: serverSearchResults(block.content),
          });
        }
        continue;
      }
      if (kind === "content_block_delta") {
        const delta = payload.delta;
        if (!delta) continue;
        const rawBlock = rawBlocks.get(payload.index ?? 0);
        if (delta.type === "text_delta" && delta.text) {
          text += delta.text;
          onDelta(delta.text);
          if (rawBlock) rawBlock.text = `${String(rawBlock.text ?? "")}${delta.text}`;
        } else if (delta.type === "thinking_delta" && delta.thinking) {
          reasoning += delta.thinking;
          onReasoning?.(delta.thinking);
          if (rawBlock) rawBlock.thinking = `${String(rawBlock.thinking ?? "")}${delta.thinking}`;
        } else if (delta.type === "input_json_delta" && delta.partial_json) {
          rawInputs.set(payload.index ?? 0, `${rawInputs.get(payload.index ?? 0) ?? ""}${delta.partial_json}`);
          const searchCall = searchCalls.get(payload.index ?? 0);
          if (searchCall) searchCall.raw += delta.partial_json;
          else {
            const call = calls.get(payload.index ?? 0);
            if (call) call.arguments += delta.partial_json;
          }
        } else if (delta.type === "signature_delta" && delta.signature) {
          signature = delta.signature;
          if (rawBlock) rawBlock.signature = delta.signature;
        }
        continue;
      }
      if (kind === "message_delta") {
        const reason = (payload as { delta?: { stop_reason?: string } }).delta?.stop_reason;
        if (typeof reason === "string") stopReason = reason;
        const outputTokens = payload.usage?.output_tokens;
        if (typeof outputTokens === "number") {
          usage = {
            inputTokens: usage?.inputTokens ?? 0,
            outputTokens,
            ...(usage?.cachedInputTokens ? { cachedInputTokens: usage.cachedInputTokens } : {}),
            ...(typeof payload.usage?.output_tokens_details?.thinking_tokens === "number"
              ? { reasoningTokens: payload.usage.output_tokens_details.thinking_tokens }
              : {}),
          };
        }
      }
      if (kind === "content_block_stop") {
        const rawBlock = rawBlocks.get(payload.index ?? 0);
        const rawInput = rawInputs.get(payload.index ?? 0);
        if (rawBlock && rawInput !== undefined) {
          try {
            rawBlock.input = JSON.parse(rawInput) as unknown;
          } catch {
            rawBlock.input = {};
          }
        }
        const searchCall = searchCalls.get(payload.index ?? 0);
        if (searchCall) {
          try {
            const parsed = JSON.parse(searchCall.raw || "{}") as { query?: unknown };
            searchQueries.set(searchCall.id, typeof parsed.query === "string" ? parsed.query : "");
          } catch {
            searchQueries.set(searchCall.id, "");
          }
        }
      }
    }

    const assistantContent = [...rawBlocks.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([, block]) => block);
    return {
      content: text,
      reasoning,
      ...(signature ? { thinkingSignature: signature } : {}),
      ...(searches.length > 0 ? { serverSearches: searches } : {}),
      toolCalls: [...calls.entries()]
        .sort((left, right) => left[0] - right[0])
        .map(([, call]) => ({ id: call.id, name: call.name, arguments: call.arguments || "{}" })),
      ...(usage ? { usage } : {}),
      ...(stopReason === "pause_turn" ? { pausedTurn: true, assistantContent } : {}),
    };
  }

  return {
    ...(options.serverTools && options.serverTools.length > 0 ? { serverTools: options.serverTools } : {}),
    async complete(request: IPURequest, signal?: AbortSignal): Promise<string> {
      const prepared = await prepareVideos(request);
      const response = await post(buildBody({ ...request, messages: prepared }, false, false), signal);
      const payload = (await response.json()) as WireMessage;
      const text = resultOf(payload).content;
      if (text.trim().length === 0) throw new Error("ipu 返回空内容");
      return text;
    },
    async countTokens(request: IPURequest, signal?: AbortSignal): Promise<number> {
      const fallback: readonly IPUMessage[] = "prompt" in request ? [{ role: "user", content: request.prompt ?? "" }] : [];
      const conversation = toAnthropicConversation(request.messages ?? fallback);
      const response = await fetchImpl(countEndpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${options.apiKey}`,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: options.model,
          ...(conversation.system ? { system: conversation.system } : {}),
          messages: conversation.messages,
        }),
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
      const conversation = toAnthropicConversation(prepared);
      const collected: IPUServerSearch[] = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const response = await post(bodyFromConversation(conversation, request.tools, false), signal);
        const payload = (await response.json()) as WireMessage;
        const result = resultOf(payload);
        if (payload.stop_reason !== "pause_turn") {
          return {
            ...result,
            ...(collected.length > 0
              ? { serverSearches: [...collected, ...(result.serverSearches ?? [])] }
              : {}),
          };
        }
        collected.push(...(result.serverSearches ?? []));
        conversation.messages.push({
          role: "assistant",
          content: (payload.content ?? []) as ContentBlock[],
        });
      }
      throw new Error("服务端搜索连续 pause_turn，超过续跑上限");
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
      const conversation = toAnthropicConversation(prepared);
      let content = "";
      let reasoning = "";
      let usage: IPUUsage | undefined;
      let thinkingSignature: string | undefined;
      const toolCalls: IPUToolCall[] = [];
      const searches: IPUServerSearch[] = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const response = await post(bodyFromConversation(conversation, request.tools, true), signal);
        if (!response.body) throw new Error("ipu 流式响应没有可读流");
        const outcome = await readStream(response.body, onDelta, onReasoning);
        content += outcome.content;
        reasoning += outcome.reasoning;
        if (outcome.usage) usage = outcome.usage;
        if (outcome.thinkingSignature) thinkingSignature = outcome.thinkingSignature;
        toolCalls.push(...outcome.toolCalls);
        searches.push(...(outcome.serverSearches ?? []));
        if (!outcome.pausedTurn) {
          return {
            content,
            reasoning,
            toolCalls,
            ...(thinkingSignature ? { thinkingSignature } : {}),
            ...(searches.length > 0 ? { serverSearches: searches } : {}),
            ...(usage ? { usage } : {}),
            finishReason: normalizeFinishReason(toolCalls.length > 0 ? "tool_use" : "end_turn"),
          };
        }
        // pause_turn：把服务端搜索的原始块原样带回，继续同一轮。
        conversation.messages.push({ role: "assistant", content: outcome.assistantContent ?? [] });
      }
      throw new Error("服务端搜索连续 pause_turn，超过续跑上限");
    },
  };
}
