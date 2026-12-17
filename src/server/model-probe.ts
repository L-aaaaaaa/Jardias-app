/**
 * 模型目录探测：用订阅 Key 拉平台 `/models`，和本地配置比对。
 *
 * 只做“配置是否存在于平台”的比对；能不能调用仍要以能力白名单为准
 * （平台会把已下线的模型也列出来）。
 */

export interface ModelProbeOptions {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMilliseconds?: number;
}

export interface ModelComparison {
  models: string[];
  configured: string[];
  /** 配置里有、平台没列出：可能名字写错或已下线。 */
  missing: string[];
  /** 平台列出、配置里没有：只是提示，不代表都要接。 */
  extra: string[];
}

export function modelsEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return trimmed.endsWith("/v1") ? `${trimmed}/models` : `${trimmed}/v1/models`;
}

export function compareModels(available: string[], configured: string[]): ModelComparison {
  const platform = [...new Set(available)].sort();
  const local = [...new Set(configured)].sort();
  const platformSet = new Set(platform);
  const localSet = new Set(local);
  return {
    models: platform,
    configured: local,
    missing: local.filter((model) => !platformSet.has(model)),
    extra: platform.filter((model) => !localSet.has(model)),
  };
}

export async function probeModels(options: ModelProbeOptions): Promise<string[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(modelsEndpoint(options.baseUrl), {
    headers: { authorization: `Bearer ${options.apiKey}` },
    signal: AbortSignal.timeout(options.timeoutMilliseconds ?? 20_000),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`模型目录请求失败（${response.status}）：${detail}`);
  }
  const payload = (await response.json()) as { data?: Array<{ id?: unknown }> };
  const models = (payload.data ?? [])
    .map((item) => item.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  if (models.length === 0) throw new Error("模型目录为空：检查 Key 与 base URL");
  return models;
}
