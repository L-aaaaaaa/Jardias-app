/**
 * openai 兼容接口的流式解析（`stream: true` 的 SSE）。
 *
 * 只做一件事：把 `data: {...}` 行拼成"最终消息 + 逐段正文回调"，
 * 让上层不必关心分块边界——delta 可能把 JSON 拆成两半，必须按行缓冲。
 */

import type { IPUUsage } from "../ipu/ipu.ts";

export interface AssembledMessage {
  content: string;
  /** DeepSeek 的 reasoning_content：推理过程单独一段。 */
  reasoning: string;
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
  usage?: IPUUsage;
  finishReason?: string;
}

interface StreamChoice {
  finish_reason?: string | null;
  delta?: {
    content?: string | null;
    reasoning_content?: string | null;
    tool_calls?: Array<{
      index?: number;
      id?: string;
      function?: { name?: string; arguments?: string };
    }>;
  };
}

export async function readCompletionStream(
  body: ReadableStream<Uint8Array>,
  onDelta: (delta: string) => void,
  onReasoning?: (delta: string) => void,
): Promise<AssembledMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const calls = new Map<number, { id: string; name: string; arguments: string }>();
  let content = "";
  let reasoning = "";
  let buffer = "";
  let usage: IPUUsage | undefined;
  let finishReason: string | undefined;

  const parseUsage = (raw: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    prompt_cache_hit_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
  } | undefined): IPUUsage | undefined => {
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
  };

  const consumeLine = (line: string): boolean => {
    const trimmed = line.trim();
    if (trimmed.length === 0) return false;
    if (!trimmed.startsWith("data:")) return false;
    const payload = trimmed.slice("data:".length).trim();
    if (payload === "[DONE]") return true;
    let parsed: { choices?: StreamChoice[]; usage?: Parameters<typeof parseUsage>[0] };
    try {
      parsed = JSON.parse(payload) as { choices?: StreamChoice[]; usage?: Parameters<typeof parseUsage>[0] };
    } catch {
      return false;
    }
    const nextUsage = parseUsage(parsed.usage);
    if (nextUsage) usage = nextUsage;
    const delta = parsed.choices?.[0]?.delta;
    const finish = parsed.choices?.[0]?.finish_reason;
    if (typeof finish === "string") finishReason = finish;
    if (!delta) return false;
    if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0) {
      reasoning += delta.reasoning_content;
      onReasoning?.(delta.reasoning_content);
    }
    if (typeof delta.content === "string" && delta.content.length > 0) {
      content += delta.content;
      onDelta(delta.content);
    }
    for (const call of delta.tool_calls ?? []) {
      const index = call.index ?? 0;
      const existing = calls.get(index) ?? { id: "", name: "", arguments: "" };
      if (call.id) existing.id = call.id;
      if (call.function?.name) existing.name += call.function.name;
      if (call.function?.arguments) existing.arguments += call.function.arguments;
      calls.set(index, existing);
    }
    return false;
  };

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf("\n");
    while (boundary !== -1) {
      const line = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 1);
      if (consumeLine(line)) {
        return {
          content,
          reasoning,
          ...(usage ? { usage } : {}),
          ...(finishReason ? { finishReason } : {}),
          toolCalls: [...calls.entries()]
            .sort((left, right) => left[0] - right[0])
            .map(([, call], index) => ({ id: call.id || `call-${index + 1}`, name: call.name, arguments: call.arguments || "{}" })),
        };
      }
      boundary = buffer.indexOf("\n");
    }
  }
  if (buffer.length > 0) consumeLine(buffer);

  return {
    content,
    reasoning,
    ...(usage ? { usage } : {}),
    ...(finishReason ? { finishReason } : {}),
    toolCalls: [...calls.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([, call], index) => ({ id: call.id || `call-${index + 1}`, name: call.name, arguments: call.arguments || "{}" })),
  };
}
