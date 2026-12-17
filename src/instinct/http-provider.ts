/**
 * Jev 的 HTTP 适配器：走 OpenAI 兼容的 /chat/completions。
 *
 * 假设（宿主接入前请确认）：Jev（默认 typesafe/jev-1.14）能通过 OpenRouter
 * 或其它 OpenAI 兼容网关访问，并接受 `response_format: json_schema` 的
 * 结构化输出请求。实际地址/模型/密钥都可用环境变量覆盖，不写死在配置里。
 *
 * 与角色主意识调用完全隔离：这里只发 capability 的指令 + 一个 JSON 输入，
 * 没有角色经验文档、历史、工具和审批能力。返回内容必须是纯 JSON，
 * 任何解释文字或 Markdown 包裹都按 invalid_output 拒绝，不猜测、不兜底。
 */

import {
  INSTINCT_DEFAULTS,
  INSTINCT_ENV,
  InstinctProviderError,
  type HttpInstinctProviderOptions,
  type InstinctProvider,
  type InstinctProviderRequest,
  type InstinctProviderResponse,
  type InstinctTokenUsage,
} from "./types.ts";

interface WireUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  cost?: number;
  prompt_cache_hit_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  completion_tokens_details?: { reasoning_tokens?: number };
  input_tokens_details?: { cached_tokens?: number };
  output_tokens_details?: { reasoning_tokens?: number };
}

interface CompletionPayload {
  choices?: Array<{ message?: { content?: string | null } }>;
  usage?: WireUsage;
}

function firstNonEmpty(...values: Array<string | undefined>): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return "";
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseUsage(raw: unknown): InstinctTokenUsage | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const usage = raw as WireUsage;
  const inputTokens = numberValue(usage.prompt_tokens) ?? numberValue(usage.input_tokens);
  const outputTokens = numberValue(usage.completion_tokens) ?? numberValue(usage.output_tokens);
  if (inputTokens === undefined || outputTokens === undefined) return undefined;
  const cachedInputTokens = numberValue(usage.prompt_cache_hit_tokens)
    ?? numberValue(usage.prompt_tokens_details?.cached_tokens)
    ?? numberValue(usage.input_tokens_details?.cached_tokens);
  const reasoningTokens = numberValue(usage.completion_tokens_details?.reasoning_tokens)
    ?? numberValue(usage.output_tokens_details?.reasoning_tokens);
  const totalTokens = numberValue(usage.total_tokens);
  const costUsd = numberValue(usage.cost);
  return {
    inputTokens,
    outputTokens,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

function positiveInteger(value: string | undefined): number | undefined {
  if (value === undefined || value.trim().length === 0) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function createHttpInstinctProvider(options: HttpInstinctProviderOptions = {}): InstinctProvider {
  const environment = options.environment ?? process.env;
  const baseUrl = firstNonEmpty(
    options.baseUrl,
    environment[INSTINCT_ENV.baseUrl],
    environment[INSTINCT_ENV.baseUrlAlt],
    INSTINCT_DEFAULTS.baseUrl,
  );
  const model = firstNonEmpty(
    options.model,
    environment[INSTINCT_ENV.model],
    environment[INSTINCT_ENV.modelAlt],
    INSTINCT_DEFAULTS.model,
  );
  const apiKeyEnv = options.apiKeyEnv ?? INSTINCT_DEFAULTS.apiKeyEnv;
  const apiKey = firstNonEmpty(
    options.apiKey,
    environment[INSTINCT_ENV.apiKey],
    environment[apiKeyEnv],
    environment["OPENROUTER_API_KEY"],
  );
  const providerName = firstNonEmpty(options.providerName) || "openrouter";
  const maxTokens = (typeof options.maxTokens === "number" && Number.isInteger(options.maxTokens) && options.maxTokens > 0
    ? options.maxTokens
    : undefined)
    ?? positiveInteger(environment[INSTINCT_ENV.maxTokens])
    ?? INSTINCT_DEFAULTS.maxTokens;
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const fetchImpl = options.fetchImpl ?? fetch;
  const unavailableReason = apiKey.length === 0
    ? `未配置直觉层 API Key：请设置环境变量 ${INSTINCT_ENV.apiKey} 或 ${apiKeyEnv}（baseUrl=${baseUrl}，model=${model}）`
    : undefined;

  return {
    provider: providerName,
    model,
    available: unavailableReason === undefined,
    ...(unavailableReason ? { unavailableReason } : {}),
    async complete(request: InstinctProviderRequest, signal?: AbortSignal): Promise<InstinctProviderResponse> {
      if (unavailableReason) throw new InstinctProviderError("provider_unavailable", unavailableReason);
      const body: Record<string, unknown> = {
        model,
        stream: false,
        max_tokens: maxTokens,
        response_format: {
          type: "json_schema",
          json_schema: {
            name: `instinct_${request.capability.replace(/[^a-zA-Z0-9_]/g, "_")}`,
            strict: true,
            schema: request.outputSchema,
          },
        },
        messages: [
          { role: "system", content: request.instructions },
          { role: "user", content: JSON.stringify(request.input) },
        ],
      };
      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${apiKey}`,
            ...(options.headers ?? {}),
          },
          body: JSON.stringify(body),
          ...(signal ? { signal } : {}),
        });
      } catch (error) {
        const name = (error as { name?: string }).name ?? "";
        if (name === "AbortError" || name === "TimeoutError") throw error;
        const message = error instanceof Error ? error.message : String(error);
        throw new InstinctProviderError("provider_error", `直觉层 HTTP 调用失败：${message}`);
      }
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(0, 300);
        throw new InstinctProviderError("provider_error", `直觉层调用失败（${response.status}）：${detail}`);
      }
      let payload: CompletionPayload;
      try {
        payload = (await response.json()) as CompletionPayload;
      } catch {
        throw new InstinctProviderError("invalid_output", "直觉层响应不是合法 JSON");
      }
      const content = payload.choices?.[0]?.message?.content;
      if (typeof content !== "string" || content.trim().length === 0) {
        throw new InstinctProviderError("invalid_output", "直觉层返回空内容");
      }
      let output: unknown;
      try {
        output = JSON.parse(content);
      } catch {
        throw new InstinctProviderError(
          "invalid_output",
          "直觉层输出不是纯 JSON（不接受解释文字、前后缀或 Markdown 代码块包裹）",
        );
      }
      const usage = parseUsage(payload.usage);
      return {
        output,
        ...(usage ? { usage } : {}),
      };
    },
  };
}
