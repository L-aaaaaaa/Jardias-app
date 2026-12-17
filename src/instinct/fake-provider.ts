/**
 * 确定性 fake provider：给测试与离线演示用，不发网络请求。
 *
 * 输出可以按能力覆盖；不覆盖时使用内置的确定性规则（仍然只产出合法形状）。
 * 它明确标注为 fake，绝不能在生产环境伪装成 Jev 的真实决定。
 */

import type {
  AddressGateInput,
  ClassifyUtteranceInput,
  InstinctCapabilityName,
  InstinctProvider,
  InstinctProviderRequest,
  InstinctProviderResponse,
  InstinctTokenUsage,
  PointerGroundingInput,
} from "./types.ts";

export type FakeInstinctOutput =
  | boolean
  | string
  | number
  | null
  | Record<string, unknown>
  | unknown[]
  | ((request: InstinctProviderRequest) => unknown);

export interface FakeInstinctProviderOptions {
  /** 按能力覆盖输出；值为函数时按请求计算。 */
  outputs?: Partial<Record<InstinctCapabilityName, FakeInstinctOutput>>;
  /** 覆盖 token 用量；返回 undefined 时台账里的用量按 0 记。 */
  usage?:
    | InstinctTokenUsage
    | ((request: InstinctProviderRequest, output: unknown) => InstinctTokenUsage | undefined);
  /** 模拟延迟（毫秒）；超时/取消测试用。 */
  delayMs?: number | ((request: InstinctProviderRequest) => number);
  /** 返回非空字符串时按错误失败，用于测试 provider 错误路径。 */
  failWith?: string | ((request: InstinctProviderRequest) => string | undefined);
  provider?: string;
  model?: string;
}

function defaultOutput(request: InstinctProviderRequest): unknown {
  switch (request.capability) {
    case "address-gate": {
      const input = request.input as AddressGateInput;
      const mentionsRole = input.text.includes(request.character) || input.text.includes("@");
      return mentionsRole;
    }
    case "step-done":
      return true;
    case "pointer-grounding": {
      const input = request.input as PointerGroundingInput;
      return {
        x: input.width !== undefined ? input.width / 2 : 0.5,
        y: input.height !== undefined ? input.height / 2 : 0.5,
      };
    }
    case "classify-utterance": {
      const input = request.input as ClassifyUtteranceInput;
      return input.labels[0];
    }
  }
}

function defaultUsage(request: InstinctProviderRequest, output: unknown): InstinctTokenUsage {
  const inputText = JSON.stringify(request.input ?? null);
  const outputText = JSON.stringify(output ?? null);
  return {
    inputTokens: Math.max(1, Math.ceil(inputText.length / 4)),
    outputTokens: Math.max(1, Math.ceil(outputText.length / 4)),
    cachedInputTokens: 0,
    reasoningTokens: 0,
  };
}

function sleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  if (!(milliseconds > 0)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("aborted"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function createFakeInstinctProvider(options: FakeInstinctProviderOptions = {}): InstinctProvider {
  const providerName = options.provider ?? "fake";
  const model = options.model ?? "fake";

  return {
    provider: providerName,
    model,
    available: true,
    async complete(request: InstinctProviderRequest, signal?: AbortSignal): Promise<InstinctProviderResponse> {
      const delay = typeof options.delayMs === "function" ? options.delayMs(request) : options.delayMs ?? 0;
      await sleep(delay, signal);
      const failure = typeof options.failWith === "function" ? options.failWith(request) : options.failWith;
      if (failure) throw new Error(failure);
      const configured = options.outputs?.[request.capability];
      const output = typeof configured === "function" ? configured(request) : configured !== undefined ? configured : defaultOutput(request);
      const usage = typeof options.usage === "function"
        ? options.usage(request, output)
        : options.usage ?? defaultUsage(request, output);
      return {
        output,
        ...(usage ? { usage } : {}),
      };
    },
  };
}
