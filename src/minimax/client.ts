/**
 * MiniMax HTTP 客户端公共层：域名、鉴权、错误分类、URL 提取。
 *
 * 不引入 SDK：只走 HTTP 直连，保持零运行时依赖。
 * 密钥只从环境变量读，不写进仓库或日志。
 */

export interface MinimaxClientOptions {
  baseUrl?: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMilliseconds?: number;
}

export interface MinimaxErrorShape {
  statusCode: number;
  message: string;
  /** 额度用尽（402）：换模型、等窗口或升级套餐。 */
  quotaExhausted: boolean;
  /** 限流（429 / 1039）：退避后重试。 */
  rateLimited: boolean;
}

export interface MinimaxClient {
  baseUrl: string;
  request(path: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<unknown>;
}

export function resolveMinimaxBaseUrl(explicit?: string): string {
  return (explicit ?? process.env.MINIMAX_BASE_URL ?? "https://api.minimax.cn/v1").replace(/\/+$/, "");
}

export function resolveMinimaxApiKey(explicit?: string): string {
  const key = explicit ?? process.env.MINIMAX_API_KEY ?? "";
  if (key.trim().length === 0) {
    throw new Error("没有可用的 MiniMax Key：请设置 MINIMAX_API_KEY 环境变量（订阅 Key 与按量 Key 不能混用）");
  }
  return key.trim();
}

/** 把服务端错误翻译成可操作的提示，不让上层只看到 HTTP 500。 */
export function describeMinimaxFailure(statusCode: number, body: unknown): MinimaxErrorShape {
  const text = typeof body === "string" ? body : JSON.stringify(body ?? {});
  const code = (() => {
    if (typeof body !== "object" || body === null) return 0;
    const record = body as Record<string, unknown>;
    const base = record.base_resp as Record<string, unknown> | undefined;
    return Number(base?.status_code ?? record.status_code ?? record.code ?? 0);
  })();
  const base = typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>).base_resp as Record<string, unknown> | undefined)
    : undefined;
  const rawMessage = (
    typeof body === "object" && body !== null
      ? (base?.status_msg as string | undefined)
        ?? ((body as Record<string, unknown>).message as string | undefined)
        ?? ((body as Record<string, unknown>).error as string | undefined)
        ?? text
      : text
  );
  const message = (typeof rawMessage === "string" ? rawMessage : JSON.stringify(rawMessage ?? text)).slice(0, 500);
  const quotaExhausted = statusCode === 402 || code === 1008;
  const rateLimited = statusCode === 429 || code === 1039;
  const hint = quotaExhausted
    ? "（额度用尽：等周额度刷新、改用 Flash，或在设置里切换模型）"
    : rateLimited
      ? "（触发限流：稍后退避重试，或降低并发）"
      : "";
  return { statusCode, message: `${message}${hint}`, quotaExhausted, rateLimited };
}

export function createMinimaxClient(options: MinimaxClientOptions = {}): MinimaxClient {
  const baseUrl = resolveMinimaxBaseUrl(options.baseUrl);
  const origin = baseUrl.replace(/\/v\d+$/, "");
  const apiKey = resolveMinimaxApiKey(options.apiKey);
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeout = options.timeoutMilliseconds ?? 120_000;

  return {
    baseUrl,
    async request(path, init = {}) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      const signal = init.signal ?? controller.signal;
      try {
        const absolute = path.startsWith("/v2/") ? `${origin}${path}` : `${baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
        const response = await fetchImpl(absolute, {
          method: init.method ?? (init.body === undefined ? "GET" : "POST"),
          headers: {
            authorization: `Bearer ${apiKey}`,
            ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
          },
          ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
          signal,
        });
        const text = await response.text();
        let parsed: unknown = {};
        try {
          parsed = text.length > 0 ? JSON.parse(text) : {};
        } catch {
          parsed = text;
        }
        if (!response.ok) {
          const failure = describeMinimaxFailure(response.status, parsed);
          throw new Error(`MiniMax 调用失败（HTTP ${response.status}）：${failure.message}`);
        }
        return parsed;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** 从任意嵌套响应里收集 http(s) URL（图片/视频地址形状不完全一致时兜底）。 */
export function collectUrls(value: unknown, limit = 20): string[] {
  const results: string[] = [];
  const walk = (node: unknown): void => {
    if (results.length >= limit || node === null || node === undefined) return;
    if (typeof node === "string") {
      if (/^https?:\/\//.test(node)) results.push(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (typeof node === "object") {
      for (const item of Object.values(node as Record<string, unknown>)) walk(item);
    }
  };
  walk(value);
  return [...new Set(results)];
}

/** 下载远程结果并转成 data URL，方便直接落资料库。 */
export async function downloadAsDataUrl(url: string, fetchImpl: typeof fetch = fetch): Promise<{ dataUrl: string; mime: string }> {
  const response = await fetchImpl(url);
  if (!response.ok) throw new Error(`下载生成结果失败（HTTP ${response.status}）`);
  const mime = response.headers.get("content-type") ?? "application/octet-stream";
  const bytes = Buffer.from(await response.arrayBuffer());
  return { dataUrl: `data:${mime};base64,${bytes.toString("base64")}`, mime };
}
