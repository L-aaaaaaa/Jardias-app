/**
 * 模型能力档案：把"某个模型能做什么"从字符串标签升级为结构化数据。
 *
 * 业务层只问能力，不按 provider 写分支；协议差异归适配器。
 */

export type InputModality = "text" | "image" | "video" | "file";
export type OutputModality = "text" | "image";
export type ToolMode = "native" | "prompt" | "none";
export type ThinkingMode = "none" | "toggle" | "adaptive" | "always";
export type StructuredOutputMode = "native" | "prompt" | "none";
export type UsageMode = "tokens" | "tokens+cache" | "estimated";

export interface ModelCapabilities {
  input: InputModality[];
  output: OutputModality[];
  /** 采样参数固定（例如 MiniMax temperature=1、top_p=0.95），界面上不应假装可调。 */
  samplingFixed: boolean;
  tools: ToolMode;
  thinking: ThinkingMode;
  structuredOutput: StructuredOutputMode;
  usage: UsageMode;
  protocols: string[];
  prefixCompletion: boolean;
  fim: boolean;
  parallelToolCalls: boolean;
  builtinTools: string[];
  safety: boolean;
}

export interface ModelLimits {
  contextTokens?: number;
  /** 可选上下文档位（例如 M4 的 400K / 1M）。 */
  contextTokensOptions?: number[];
  maxOutputTokens?: number;
}

export interface ModelPricing {
  /** 每百万输入 token 的价格，单位由 currency 表示。 */
  inputPerMillion?: number;
  cachedInputPerMillion?: number;
  outputPerMillion?: number;
  currency?: string;
}

export interface ReasoningEffort {
  id: string;
  name: string;
  default?: boolean;
}

export interface ModelProfile {
  provider: string;
  /** 配置里的短名，例如 v4-flash。 */
  name: string;
  /** API 真实模型 ID，例如 deepseek-v4-flash。 */
  model: string;
  aliases: string[];
  displayName: string;
  capabilities: ModelCapabilities;
  limits: ModelLimits;
  pricing: ModelPricing;
  reasoningEfforts: ReasoningEffort[];
  /** 保留原始配置，便于诊断；业务层不应依赖。 */
  rawTags: string[];
}

export type CapabilityNeed = "text" | "image" | "video" | "file" | "tools" | "thinking" | "structuredOutput";

const DEFAULT_CAPABILITIES: ModelCapabilities = {
  input: ["text"],
  output: ["text"],
  samplingFixed: false,
  tools: "prompt",
  thinking: "none",
  structuredOutput: "prompt",
  usage: "estimated",
  protocols: ["chat"],
  prefixCompletion: false,
  fim: false,
  parallelToolCalls: false,
  builtinTools: [],
  safety: false,
};

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

/**
 * 兼容旧 `caps` 字符串数组，也接受结构化覆盖。
 * 未知标签不报错，只保留在 rawTags 里，避免配置升级时炸掉。
 */
export function normalizeCapabilities(
  input?: string[] | Partial<ModelCapabilities>,
): ModelCapabilities {
  if (!input) return { ...DEFAULT_CAPABILITIES, input: [...DEFAULT_CAPABILITIES.input], output: ["text"] };
  if (!Array.isArray(input)) {
    return {
      ...DEFAULT_CAPABILITIES,
      ...input,
      input: input.input ?? [...DEFAULT_CAPABILITIES.input],
      output: input.output ?? [...DEFAULT_CAPABILITIES.output],
      protocols: input.protocols ?? [...DEFAULT_CAPABILITIES.protocols],
      builtinTools: input.builtinTools ?? [],
    };
  }
  const tags = new Set(input);
  const capabilities: ModelCapabilities = {
    ...DEFAULT_CAPABILITIES,
    input: [...DEFAULT_CAPABILITIES.input],
    output: ["text"],
    protocols: ["chat"],
    builtinTools: [],
  };
  if (tags.has("text")) capabilities.input = ["text"];
  if (tags.has("vision") || tags.has("image")) capabilities.input = unique([...capabilities.input, "image"]);
  if (tags.has("video")) capabilities.input = unique([...capabilities.input, "video"]);
  if (tags.has("file") || tags.has("document")) capabilities.input = unique([...capabilities.input, "file"]);
  if (tags.has("tool_call") || tags.has("tools")) capabilities.tools = "native";
  if (tags.has("thinking") || tags.has("reasoning_stream")) capabilities.thinking = "toggle";
  if (tags.has("json") || tags.has("structured_output")) capabilities.structuredOutput = "native";
  if (tags.has("parallel_tools")) capabilities.parallelToolCalls = true;
  if (tags.has("sampling_fixed")) capabilities.samplingFixed = true;
  return capabilities;
}

export function supports(profile: ModelProfile, need: CapabilityNeed): boolean {
  switch (need) {
    case "text":
      return profile.capabilities.input.includes("text");
    case "image":
      return profile.capabilities.input.includes("image");
    case "video":
      return profile.capabilities.input.includes("video");
    case "file":
      return profile.capabilities.input.includes("file");
    case "tools":
      return profile.capabilities.tools !== "none";
    case "thinking":
      return profile.capabilities.thinking !== "none";
    case "structuredOutput":
      return profile.capabilities.structuredOutput !== "none";
  }
}

/** 给块 0 展示的人话能力标签，不参与任何请求判断。 */
export function capabilityLabels(profile: ModelProfile): string[] {
  const labels: string[] = [];
  const cap = profile.capabilities;
  if (cap.input.includes("text")) labels.push("文本");
  if (cap.input.includes("image")) labels.push("视觉(image)");
  if (cap.input.includes("video")) labels.push("视频(video)");
  if (cap.input.includes("file")) labels.push("文件");
  if (cap.samplingFixed) labels.push("采样固定");
  if (cap.tools === "native") labels.push("工具调用");
  else if (cap.tools === "prompt") labels.push("提示词工具");
  if (cap.thinking !== "none") labels.push("思考");
  if (cap.structuredOutput === "native") labels.push("JSON");
  if (cap.usage === "tokens") labels.push("真实用量");
  if (cap.usage === "tokens+cache") labels.push("真实用量+缓存");
  if (cap.prefixCompletion) labels.push("前缀续写");
  if (cap.fim) labels.push("FIM");
  return labels;
}
