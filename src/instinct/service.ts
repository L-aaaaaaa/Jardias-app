/**
 * 直觉层服务：把"注册过的能力 + provider + 预算/超时/台账"组装成一个宿主
 * 可直接调用的能力服务。
 *
 * 服务本身不落盘（台账通过注入的 sink 交给宿主）、不接触角色经验文档，
 * 也不保存任何跨回合会话状态；它只维护"某回合已用次数 / 序号"这类计数。
 */

import { usageFromTokens } from "../experience/usage-store.ts";
import { BUILTIN_CAPABILITIES, createCapabilityRegistry } from "./capabilities.ts";
import { createHttpInstinctProvider } from "./http-provider.ts";
import {
  INSTINCT_DEFAULTS,
  INSTINCT_ENV,
  type HttpInstinctProviderOptions,
  type InstinctCallResult,
  type InstinctCapabilityName,
  type InstinctClock,
  type InstinctFailure,
  type InstinctFailureCode,
  type InstinctLedgerEvent,
  type InstinctProvider,
  type InstinctProviderRequest,
  type InstinctProviderResponse,
  type InstinctRequest,
  type InstinctService,
  type InstinctServiceOptions,
  type InstinctSuccess,
  type InstinctTokenUsage,
  type InstinctUsageRecord,
} from "./types.ts";

function parseSwitch(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

function resolveEnabled(fallback: boolean | undefined, environment: Record<string, string | undefined>): boolean {
  const raw = environment[INSTINCT_ENV.enabled];
  if (raw !== undefined) return parseSwitch(raw);
  return fallback ?? false;
}

function parseNonNegativeInteger(value: string | undefined): number | undefined {
  if (value === undefined || value.trim().length === 0) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function resolveMaxCallsPerTurn(explicit: number | undefined, environment: Record<string, string | undefined>): number {
  if (explicit !== undefined && Number.isInteger(explicit) && explicit >= 0) return explicit;
  const raw = environment[INSTINCT_ENV.maxCallsPerTurn] ?? environment[INSTINCT_ENV.turnBudget];
  return parseNonNegativeInteger(raw) ?? INSTINCT_DEFAULTS.maxCallsPerTurn;
}

function resolveTimeoutMs(explicit: number | undefined, environment: Record<string, string | undefined>): number {
  if (explicit !== undefined && Number.isFinite(explicit) && explicit > 0) return Math.round(explicit);
  const raw = environment[INSTINCT_ENV.timeoutMs];
  const parsed = parseNonNegativeInteger(raw);
  return parsed !== undefined && parsed > 0 ? parsed : INSTINCT_DEFAULTS.timeoutMs;
}

function tokenCount(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function normalizeUsage(usage: InstinctTokenUsage | undefined): InstinctUsageRecord {
  return {
    inputTokens: tokenCount(usage?.inputTokens),
    cachedInputTokens: tokenCount(usage?.cachedInputTokens),
    outputTokens: tokenCount(usage?.outputTokens),
    reasoningTokens: tokenCount(usage?.reasoningTokens),
  };
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.trim().length > 0 ? message : "未知错误";
}

function failureCodeOf(error: unknown): InstinctFailureCode | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return code === "provider_unavailable" || code === "provider_error" || code === "invalid_output"
    ? code
    : undefined;
}

/** 即使 provider 忽略 abort signal，服务自己也要能按时结束，不能永久挂起。 */
function raceWithAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void work.catch(() => {});
    return Promise.reject(signal.reason ?? new Error("aborted"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      void work.catch(() => {});
      reject(signal.reason ?? new Error("aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export function createInstinctService(options: InstinctServiceOptions = {}): InstinctService {
  const environment = options.environment ?? process.env;
  const clock: InstinctClock = options.clock ?? { now: () => new Date().toISOString() };
  const registry = createCapabilityRegistry(BUILTIN_CAPABILITIES);
  const usedByTurn = new Map<string, number>();
  const sequenceByTurn = new Map<string, number>();
  const maxCallsPerTurn = resolveMaxCallsPerTurn(options.maxCallsPerTurn, environment);
  const timeoutMs = resolveTimeoutMs(options.timeoutMs, environment);
  let enabled = resolveEnabled(options.enabled, environment);

  const httpOptions: HttpInstinctProviderOptions = {
    ...options.http,
    environment: options.http?.environment ?? environment,
  };
  if (httpOptions.fetchImpl === undefined && options.fetchImpl !== undefined) {
    httpOptions.fetchImpl = options.fetchImpl;
  }
  const provider: InstinctProvider = options.provider ?? createHttpInstinctProvider(httpOptions);
  const ledger = options.ledger;

  function writeLedger(event: InstinctLedgerEvent): void {
    if (!ledger) return;
    try {
      const result = ledger(event);
      if (result && typeof (result as Promise<void>).then === "function") {
        void Promise.resolve(result).catch(() => {});
      }
    } catch {
      // 台账是宿主的职责；落盘失败不能影响直觉判断本身。
    }
  }

  function buildLedgerEvent(args: {
    character: string;
    turnId: string;
    capability: string;
    purpose: string;
    sequence: number;
    usage: InstinctUsageRecord;
    costUsd: number | undefined;
    latencyMs: number;
  }): InstinctLedgerEvent {
    const icp = usageFromTokens(
      {
        inputTokens: args.usage.inputTokens,
        outputTokens: args.usage.outputTokens,
        cachedInputTokens: args.usage.cachedInputTokens,
        reasoningTokens: args.usage.reasoningTokens,
      },
      "",
      options.pricing,
    );
    const costUsd = args.costUsd ?? icp.costUsd;
    return {
      id: `${args.turnId}-instinct-${args.sequence}`,
      character: args.character,
      turnId: args.turnId,
      at: clock.now(),
      kind: "instinct",
      lane: "instinct",
      capability: args.capability,
      purpose: args.purpose,
      provider: provider.provider,
      model: provider.model,
      inputTokens: args.usage.inputTokens,
      cachedInputTokens: args.usage.cachedInputTokens,
      outputTokens: args.usage.outputTokens,
      reasoningTokens: args.usage.reasoningTokens,
      inputIcp: icp.inputIcp,
      cachedInputIcp: icp.cachedInputIcp ?? 0,
      reasoningIcp: icp.reasoningIcp,
      answerIcp: icp.answerIcp,
      totalIcp: icp.totalIcp,
      ...(costUsd !== undefined ? { costUsd } : {}),
      latencyMs: args.latencyMs,
      round: args.sequence,
    };
  }

  async function call<C extends InstinctCapabilityName>(request: InstinctRequest<C>): Promise<InstinctCallResult<C>> {
    const raw = request as unknown as {
      capability?: unknown;
      character?: unknown;
      turnId?: unknown;
      input?: unknown;
      purpose?: unknown;
      signal?: AbortSignal;
    } | undefined;
    const rawCapability = typeof raw?.capability === "string" ? raw.capability : "";
    const character = typeof raw?.character === "string" ? raw.character : "";
    const turnId = typeof raw?.turnId === "string" ? raw.turnId : "";

    const invalidRequest = (reason: string): InstinctFailure => ({
      ok: false,
      capability: rawCapability,
      character,
      turnId,
      code: "invalid_request",
      reason,
    });

    if (!raw || typeof raw !== "object") return invalidRequest("直觉请求必须是对象");
    if (character.trim().length === 0) return invalidRequest("直觉请求缺少 character：角色归属必填");
    if (turnId.trim().length === 0) return invalidRequest("直觉请求缺少 turnId：回合归属必填");

    const definition = registry.get(rawCapability);
    if (!definition) {
      return {
        ok: false,
        capability: rawCapability,
        character,
        turnId,
        code: "unknown_capability",
        reason: `未知的直觉能力：${rawCapability || "(空)"}；已注册：${[...registry.keys()].join("、")}`,
      };
    }
    const inputValidation = definition.validateInput(raw.input);
    if (!inputValidation.ok) {
      return {
        ok: false,
        capability: definition.name,
        character,
        turnId,
        code: "invalid_request",
        reason: `${definition.name} 输入不符合约束：${inputValidation.reason}`,
      };
    }

    const purpose = typeof raw.purpose === "string" && raw.purpose.trim().length > 0
      ? raw.purpose
      : `instinct:${definition.name}`;

    if (!enabled) {
      return {
        ok: false,
        capability: definition.name,
        character,
        turnId,
        code: "disabled",
        reason: "直觉层已关闭（kill switch）",
        purpose,
        provider: provider.provider,
        model: provider.model,
      };
    }
    if (raw.signal?.aborted) {
      return {
        ok: false,
        capability: definition.name,
        character,
        turnId,
        code: "aborted",
        reason: "直觉层调用已取消",
        purpose,
        provider: provider.provider,
        model: provider.model,
      };
    }
    if (!provider.available) {
      return {
        ok: false,
        capability: definition.name,
        character,
        turnId,
        code: "provider_unavailable",
        reason: provider.unavailableReason ?? "直觉层 provider 不可用",
        purpose,
        provider: provider.provider,
        model: provider.model,
      };
    }
    const used = usedByTurn.get(turnId) ?? 0;
    if (used >= maxCallsPerTurn) {
      return {
        ok: false,
        capability: definition.name,
        character,
        turnId,
        code: "budget_exhausted",
        reason: `本回合直觉层调用次数已达上限（${maxCallsPerTurn}）`,
        purpose,
        provider: provider.provider,
        model: provider.model,
      };
    }

    const providerRequest: InstinctProviderRequest = {
      capability: definition.name,
      character,
      input: inputValidation.value,
      purpose,
      instructions: definition.instructions({ character, input: inputValidation.value }),
      outputSchema: definition.outputSchema(inputValidation.value),
    };

    const sequence = (sequenceByTurn.get(turnId) ?? 0) + 1;
    sequenceByTurn.set(turnId, sequence);
    usedByTurn.set(turnId, used + 1);

    const startedAt = performance.now();
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combined = raw.signal
      ? AbortSignal.any([timeoutSignal, raw.signal])
      : timeoutSignal;

    let response: InstinctProviderResponse;
    try {
      response = await raceWithAbort(provider.complete(providerRequest, combined), combined);
    } catch (error) {
      const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
      let code: InstinctFailureCode;
      let reason: string;
      if (raw.signal?.aborted) {
        code = "aborted";
        reason = "直觉层调用已取消";
      } else if (timeoutSignal.aborted) {
        code = "timeout";
        reason = `直觉层调用超时（${timeoutMs}ms）`;
      } else {
        code = failureCodeOf(error) ?? "provider_error";
        reason = errorMessage(error);
      }
      const usage = normalizeUsage(undefined);
      writeLedger(buildLedgerEvent({
        character,
        turnId,
        capability: definition.name,
        purpose,
        sequence,
        usage,
        costUsd: undefined,
        latencyMs,
      }));
      return {
        ok: false,
        capability: definition.name,
        character,
        turnId,
        code,
        reason,
        purpose,
        provider: provider.provider,
        model: provider.model,
        latencyMs,
        sequence,
      };
    }

    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
    const usage = normalizeUsage(response.usage);
    const providerCost = typeof response.usage?.costUsd === "number" && Number.isFinite(response.usage.costUsd)
      ? response.usage.costUsd
      : undefined;
    const outputValidation = definition.validateOutput(response.output, inputValidation.value);
    if (!outputValidation.ok) {
      writeLedger(buildLedgerEvent({
        character,
        turnId,
        capability: definition.name,
        purpose,
        sequence,
        usage,
        costUsd: providerCost,
        latencyMs,
      }));
      return {
        ok: false,
        capability: definition.name,
        character,
        turnId,
        code: "invalid_output",
        reason: `${definition.name} 输出不符合约束：${outputValidation.reason}`,
        purpose,
        provider: provider.provider,
        model: provider.model,
        latencyMs,
        sequence,
      };
    }

    writeLedger(buildLedgerEvent({
      character,
      turnId,
      capability: definition.name,
      purpose,
      sequence,
      usage,
      costUsd: providerCost,
      latencyMs,
    }));
    const success: InstinctSuccess<C> = {
      ok: true,
      capability: definition.name as C,
      character,
      turnId,
      purpose,
      provider: provider.provider,
      model: provider.model,
      value: outputValidation.value as InstinctSuccess<C>["value"],
      usage,
      latencyMs,
      sequence,
    };
    return success;
  }

  return {
    get enabled() {
      return enabled;
    },
    provider: provider.provider,
    model: provider.model,
    maxCallsPerTurn,
    timeoutMs,
    call,
    setEnabled(value: boolean) {
      enabled = value;
    },
    finishTurn(turnId: string) {
      usedByTurn.delete(turnId);
      sequenceByTurn.delete(turnId);
    },
    callsUsed(turnId: string) {
      return usedByTurn.get(turnId) ?? 0;
    },
    capabilities() {
      return [...registry.keys()] as InstinctCapabilityName[];
    },
  };
}
