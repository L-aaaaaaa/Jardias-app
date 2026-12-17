/**
 * 直觉层（本能层）：把轻量 Jev 决策做成宿主管理的能力服务。
 *
 * 边界（实现与文档都必须守住）：
 *   - 只做单步、有界的判断；不做自由聊天，不审批动作，不直接执行动作；
 *   - 不携带角色的经验文档 / 历史，输入只有该能力声明的小对象，输出经严格校验；
 *   - 归属只有角色（character）与回合（turnId）；
 *   - 每次实际尝试都产出一条 CallEvent 兼容的台账事件，由宿主注入的 sink 落盘。
 */

import type { CallEvent } from "../experience/call-store.ts";

export const INSTINCT_DEFAULTS = {
  baseUrl: "https://openrouter.ai/api/v1",
  model: "typesafe/jev-1.14",
  apiKeyEnv: "JEVMODEL_API_KEY",
  maxCallsPerTurn: 8,
  timeoutMs: 5000,
  maxTokens: 512,
} as const;

export const INSTINCT_ENV = {
  enabled: "JARDIAS_INSTINCT_ENABLED",
  baseUrl: "JARDIAS_INSTINCT_BASE_URL",
  /** JEVMODEL 网关地址（可选别名，优先级低于 JARDIAS_INSTINCT_BASE_URL）。 */
  baseUrlAlt: "JEVMODEL_BASE_URL",
  model: "JARDIAS_INSTINCT_MODEL",
  /** JEVMODEL 模型 ID（可选别名，优先级低于 JARDIAS_INSTINCT_MODEL）。 */
  modelAlt: "JEVMODEL_MODEL",
  apiKey: "JARDIAS_INSTINCT_API_KEY",
  maxCallsPerTurn: "JARDIAS_INSTINCT_MAX_CALLS_PER_TURN",
  /** 兼容别名；与上面同时存在时以上面为准。 */
  turnBudget: "JARDIAS_INSTINCT_TURN_BUDGET",
  timeoutMs: "JARDIAS_INSTINCT_TIMEOUT_MS",
  maxTokens: "JARDIAS_INSTINCT_MAX_TOKENS",
} as const;

export type InstinctEnvironment = Record<string, string | undefined>;

// ---------------------------------------------------------------------------
// 能力输入 / 输出
// ---------------------------------------------------------------------------

/** address-gate：判断一段发言是否在称呼当前角色。 */
export interface AddressGateInput {
  text: string;
  /** 可选：最近几行上下文；不传就只看 text。 */
  context?: string;
}

/** step-done：判断一个步骤是否完成。 */
export interface StepDoneInput {
  step: string;
  observation: string;
}

/** pointer-grounding：在图像里定位目标。没有 width/height 时坐标是 0..1 归一化值。 */
export interface PointerGroundingInput {
  /** 图像 URL / data URL；不经过角色的经验文档，只作为本能力的输入。 */
  image: string;
  target: string;
  width?: number;
  height?: number;
}

/** classify-utterance：从给定标签里选一个。 */
export interface ClassifyUtteranceInput {
  text: string;
  labels: string[];
}

export interface InstinctInputMap {
  "address-gate": AddressGateInput;
  "step-done": StepDoneInput;
  "pointer-grounding": PointerGroundingInput;
  "classify-utterance": ClassifyUtteranceInput;
}

export type InstinctCapabilityName = keyof InstinctInputMap;

export interface PointerGroundingOutput {
  x: number;
  y: number;
}

/**
 * 规范化后的输出。address-gate 的 bool 与 {addressed: boolean} 两种合法形状
 * 都归一成 boolean，调用方不用自己拆。
 */
export interface InstinctOutputMap {
  "address-gate": boolean;
  "step-done": boolean;
  "pointer-grounding": PointerGroundingOutput;
  "classify-utterance": string;
}

export type InstinctOutput = InstinctOutputMap[InstinctCapabilityName];

// ---------------------------------------------------------------------------
// 请求 / 结果
// ---------------------------------------------------------------------------

export interface InstinctRequestBase {
  /** 角色持久单位；必填，不允许空串。 */
  character: string;
  /** 一轮工作的归属；必填，不允许空串。 */
  turnId: string;
  /** 台账里的业务目的；默认 `instinct:<capability>`。 */
  purpose?: string;
  signal?: AbortSignal;
}

export type InstinctRequest<C extends InstinctCapabilityName = InstinctCapabilityName> = {
  [K in C]: InstinctRequestBase & {
    capability: K;
    input: InstinctInputMap[K];
  };
}[C];

export interface InstinctUsageRecord {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}

export type InstinctFailureCode =
  | "disabled"
  | "unknown_capability"
  | "invalid_request"
  | "provider_unavailable"
  | "budget_exhausted"
  | "aborted"
  | "timeout"
  | "provider_error"
  | "invalid_output";

export interface InstinctSuccess<C extends InstinctCapabilityName = InstinctCapabilityName> {
  ok: true;
  capability: C;
  character: string;
  turnId: string;
  purpose: string;
  provider: string;
  model: string;
  value: InstinctOutputMap[C];
  usage: InstinctUsageRecord;
  latencyMs: number;
  /** 本回合内本次调用的唯一序号（从 1 开始）。 */
  sequence: number;
}

export interface InstinctFailure {
  ok: false;
  capability: string;
  character: string;
  turnId: string;
  code: InstinctFailureCode;
  reason: string;
  purpose?: string;
  provider?: string;
  model?: string;
  latencyMs?: number;
  sequence?: number;
}

export type InstinctCallResult<C extends InstinctCapabilityName = InstinctCapabilityName> =
  | InstinctSuccess<C>
  | InstinctFailure;

// ---------------------------------------------------------------------------
// 能力定义（注册表）
// ---------------------------------------------------------------------------

export type InstinctValidation<T> =
  | { ok: true; value: T }
  | { ok: false; reason: string };

/**
 * 一个已注册能力 = 输入校验 + 输出校验 + 给模型的 JSON Schema 与指令。
 * 服务只认这里注册过的名字；未知能力直接拒绝，不发给模型。
 */
export interface InstinctCapabilityDefinition {
  readonly name: InstinctCapabilityName;
  readonly description: string;
  validateInput(input: unknown): InstinctValidation<unknown>;
  validateOutput(output: unknown, input: unknown): InstinctValidation<unknown>;
  outputSchema(input: unknown): Record<string, unknown>;
  instructions(context: { character: string; input: unknown }): string;
}

// ---------------------------------------------------------------------------
// Provider（模型适配器）
// ---------------------------------------------------------------------------

export interface InstinctTokenUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
  costUsd?: number;
}

export interface InstinctProviderRequest {
  capability: InstinctCapabilityName;
  character: string;
  input: unknown;
  purpose: string;
  /** 直接可用的系统指令；不含角色经验文档与历史。 */
  instructions: string;
  outputSchema: Record<string, unknown>;
}

export interface InstinctProviderResponse {
  /** 供应商返回的原始 JSON 值；是否合法由能力校验器决定。 */
  output: unknown;
  usage?: InstinctTokenUsage;
}

export interface InstinctProvider {
  readonly provider: string;
  readonly model: string;
  /** 没有密钥/地址时为 false；此时服务返回 provider_unavailable，绝不伪造决定。 */
  readonly available: boolean;
  readonly unavailableReason?: string;
  complete(request: InstinctProviderRequest, signal?: AbortSignal): Promise<InstinctProviderResponse>;
}

export interface HttpInstinctProviderOptions {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  /** 默认 JEVMODEL_API_KEY。 */
  apiKeyEnv?: string;
  /** 写入台账的 provider 名；默认 openrouter。 */
  providerName?: string;
  environment?: InstinctEnvironment;
  /** 测试注入点；默认全局 fetch。 */
  fetchImpl?: typeof fetch;
  headers?: Record<string, string>;
  maxTokens?: number;
}

export class InstinctProviderError extends Error {
  readonly code: "provider_unavailable" | "provider_error" | "invalid_output";

  constructor(code: "provider_unavailable" | "provider_error" | "invalid_output", message: string) {
    super(message);
    this.name = "InstinctProviderError";
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// 台账
// ---------------------------------------------------------------------------

/**
 * 与 CallEvent 结构兼容：宿主可直接 appendCallEvent(characterDirectory, event)。
 * kind / lane 固定为 instinct；round 是本回合内的唯一调用序号。
 */
export type InstinctLedgerEvent = CallEvent & {
  kind: "instinct";
  lane: "instinct";
  capability: string;
  purpose: string;
  provider: string;
  model: string;
  round: number;
};

/** 宿主注入的落盘回调；同步抛错或异步 reject 都不能影响直觉服务本身。 */
export type InstinctLedgerSink = (event: InstinctLedgerEvent) => void | Promise<void>;

// ---------------------------------------------------------------------------
// 服务
// ---------------------------------------------------------------------------

export interface InstinctClock {
  now(): string;
}

export interface InstinctPricing {
  inputPerMillion?: number;
  cachedInputPerMillion?: number;
  outputPerMillion?: number;
  currency?: string;
}

export interface InstinctServiceOptions {
  /** 注入 provider；不传则按环境变量创建 HTTP（Jev）适配器。 */
  provider?: InstinctProvider;
  /** 不传 provider 时给 HTTP 适配器的覆盖项。 */
  http?: HttpInstinctProviderOptions;
  /** 便捷的 fetch 注入点；http.fetchImpl 优先。 */
  fetchImpl?: typeof fetch;
  /** 默认 process.env。 */
  environment?: InstinctEnvironment;
  /** 环境变量 JARDIAS_INSTINCT_ENABLED 存在时以它为准（kill switch）。 */
  enabled?: boolean;
  /** 每回合调用上限，默认 8；显式值 > 环境变量 > 默认。 */
  maxCallsPerTurn?: number;
  /** 单次调用超时毫秒数，默认 5000；显式值 > 环境变量 > 默认。 */
  timeoutMs?: number;
  ledger?: InstinctLedgerSink;
  clock?: InstinctClock;
  pricing?: InstinctPricing;
}

export interface InstinctService {
  readonly enabled: boolean;
  readonly provider: string;
  readonly model: string;
  readonly maxCallsPerTurn: number;
  readonly timeoutMs: number;
  call<C extends InstinctCapabilityName>(request: InstinctRequest<C>): Promise<InstinctCallResult<C>>;
  /** 运行时开关；宿主可接设置项。环境变量在创建时决定初始值。 */
  setEnabled(enabled: boolean): void;
  /** 回合结束释放预算与序号；应在该回合所有直觉调用都结束之后调用。 */
  finishTurn(turnId: string): void;
  /** 本回合已用的调用次数（含失败但已发起模型请求的次数）。 */
  callsUsed(turnId: string): number;
  /** 已注册能力名。 */
  capabilities(): readonly InstinctCapabilityName[];
}
