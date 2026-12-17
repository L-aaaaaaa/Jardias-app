/**
 * ipu 配置解析：配置里只写环境变量的**名字**，运行时从 process.env 取值。
 *
 * 这一条跟参考项目保持一致（Jardias2 的 ipu_config.json、DSH2 的 apiKeyEnv）：
 * 密钥永远不落配置文件，配置文件可以进版本库。
 */

import { existsSync, readFileSync } from "node:fs";
import type { IPU } from "../ipu/ipu.ts";
import type { ModelCapabilities, ModelLimits, ModelPricing, ReasoningEffort } from "../yinao/capabilities.ts";
import { createProtocolIPU } from "../yinao/protocols/index.ts";

export interface IPUEntry {
  id: string;
  /** 单个模型覆盖供应商的接入地址（Anthropic / Responses 与 Chat 的 base URL 不同）。 */
  base_url?: string;
  caps?: string[];
  displayName?: string;
  aliases?: string[];
  capabilities?: Partial<ModelCapabilities>;
  limits?: ModelLimits;
  pricing?: ModelPricing;
  reasoningEfforts?: ReasoningEffort[];
  /** 思考参数映射；不写则继承供应商，再没有就是 none。 */
  thinking_mode?: string;
  /** 协议名；目前只有 openai-chat。 */
  protocol?: string;
}

export interface ProviderEntry {
  name: string;
  api_key_env: string;
  base_url: string;
  /** 供应商级默认思考参数映射；模型条目可覆盖。 */
  thinking_mode?: string;
  protocol?: string;
  ipus: Record<string, IPUEntry | string>;
}

export interface IPUConfigFile {
  version: number;
  providers: ProviderEntry[];
}

export interface Selection {
  provider?: string;
  ipu?: string;
}

export interface ResolvedIPU {
  provider: string;
  ipu: string;
  model: string;
  baseUrl: string;
  apiKeyEnv: string;
  apiKey: string;
  thinkingMode: ThinkingMode;
  /** 思考不能关的模型（MiniMax M4 / M3.1-Flash）为 false；省略按 true 处理。 */
  thinkingCanDisable?: boolean;
  /** 模型支持的供应商服务端工具（如 web_search）。 */
  serverTools?: string[];
  /** 模型是否支持前缀续写（DeepSeek beta）。 */
  prefixCompletion?: boolean;
  /** 模型是否支持 FIM（DeepSeek beta）。 */
  fim?: boolean;
  protocol: "openai-chat" | "openai-responses" | "anthropic";
}

export type ThinkingMode = "none" | "toggle" | "enable" | "split" | "effort";

export function normalizeThinkingMode(value: string | undefined): ThinkingMode {
  return value === "toggle" || value === "enable" || value === "split" || value === "effort" || value === "none"
    ? value
    : "none";
}

export interface ResolvedIPUBundle {
  ipu: IPU | null;
  resolved: ResolvedIPU | null;
  /** 没解析成功时给出人话原因（不会回显密钥）。 */
  reason: string;
}

export type Environment = Record<string, string | undefined>;

export function loadIPUConfig(filePath: string): IPUConfigFile {
  if (!existsSync(filePath)) throw new Error(`找不到 ipu 配置: ${filePath}`);
  const parsed = JSON.parse(readFileSync(filePath, "utf8")) as IPUConfigFile;
  if (!Array.isArray(parsed.providers) || parsed.providers.length === 0) throw new Error("ipu 配置里没有 providers");
  return parsed;
}

function modelIdOf(entry: IPUEntry | string): string {
  return typeof entry === "string" ? entry : entry.id;
}

export function resolveIPUSelection(
  config: IPUConfigFile,
  selection: Selection,
  environment: Environment,
): ResolvedIPU {
  const provider = selection.provider
    ? config.providers.find((item) => item.name === selection.provider)
    : config.providers[0];
  if (!provider) throw new Error(`没有这个供应商: ${selection.provider}`);
  const ipuNames = Object.keys(provider.ipus);
  if (ipuNames.length === 0) throw new Error(`供应商 ${provider.name} 没有配置任何 ipu`);
  const ipuName = selection.ipu ?? ipuNames[0];
  const entry = provider.ipus[ipuName];
  if (!entry) throw new Error(`供应商 ${provider.name} 下没有 ipu: ${ipuName}`);
  const entryRecord: Partial<IPUEntry> = typeof entry === "string" ? {} : entry;
  const thinkingMode = normalizeThinkingMode(entryRecord.thinking_mode ?? provider.thinking_mode);
  const thinkingCanDisable = entryRecord.capabilities?.thinking !== "always";
  const serverTools = entryRecord.capabilities?.builtinTools ?? [];
  const prefixCompletion = entryRecord.capabilities?.prefixCompletion === true;
  const fim = entryRecord.capabilities?.fim === true;
  const requestedProtocol = entryRecord.protocol ?? provider.protocol ?? "openai-chat";
  const protocol = requestedProtocol === "openai-responses" || requestedProtocol === "anthropic"
    ? requestedProtocol
    : "openai-chat";
  return {
    provider: provider.name,
    ipu: ipuName,
    model: modelIdOf(entry),
    baseUrl: entryRecord.base_url ?? provider.base_url,
    apiKeyEnv: provider.api_key_env,
    apiKey: environment[provider.api_key_env] ?? "",
    thinkingMode,
    thinkingCanDisable,
    ...(serverTools.length > 0 ? { serverTools } : {}),
    ...(prefixCompletion ? { prefixCompletion } : {}),
    ...(fim ? { fim } : {}),
    protocol,
  };
}

export function createIPUFromConfig(
  config: IPUConfigFile,
  selection: Selection,
  environment: Environment,
  overrides?: {
    temperature?: number;
    maxTokens?: number;
    thinkingEnabled?: boolean;
    reasoningEffort?: string;
  },
): ResolvedIPUBundle {
  let resolved: ResolvedIPU;
  try {
    resolved = resolveIPUSelection(config, selection, environment);
  } catch (error) {
    return { ipu: null, resolved: null, reason: error instanceof Error ? error.message : String(error) };
  }
  if (resolved.apiKey.length === 0) {
    return {
      ipu: null,
      resolved,
      reason: `没有找到环境变量 ${resolved.apiKeyEnv}，先用回声 ipu`,
    };
  }
  return {
    ipu: createProtocolIPU(resolved.protocol, {
      baseUrl: resolved.baseUrl,
    apiKey: resolved.apiKey,
    model: resolved.model,
    provider: resolved.provider,
    thinkingMode: resolved.thinkingMode,
    thinkingCanDisable: resolved.thinkingCanDisable ?? true,
    ...(resolved.serverTools ? { serverTools: resolved.serverTools } : {}),
    ...(resolved.prefixCompletion ? { prefixCompletion: true } : {}),
    ...(resolved.fim ? { fim: true } : {}),
    thinkingEnabled: overrides?.thinkingEnabled,
    reasoningEffort: overrides?.reasoningEffort,
    temperature: overrides?.temperature,
      maxTokens: overrides?.maxTokens,
    }),
    resolved,
    reason: `使用 ${resolved.provider}/${resolved.ipu}（${resolved.model}）`,
  };
}

/** 只暴露"有没有配"，绝不回显密钥。 */
export function describeIPUBundle(bundle: ResolvedIPUBundle): Record<string, unknown> {
  return {
    configured: bundle.ipu !== null,
    provider: bundle.resolved?.provider ?? null,
    ipu: bundle.resolved?.ipu ?? null,
    model: bundle.resolved?.model ?? null,
    baseUrl: bundle.resolved?.baseUrl ?? null,
    apiKeyEnv: bundle.resolved?.apiKeyEnv ?? null,
    reason: bundle.reason,
  };
}
