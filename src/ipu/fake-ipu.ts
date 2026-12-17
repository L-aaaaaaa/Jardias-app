/**
 * 确定性假 ipu：按预置响应顺序返回，记录每次调用。
 * 响应耗尽时直接报错——测试必须显式声明每次调用的期望，不允许静默兜底。
 */

import type { IPU, IPURequest } from "./ipu.ts";

export interface FakeIPU extends IPU {
  readonly calls: IPURequest[];
}

export function createFakeIPU(responses: string[]): FakeIPU {
  const calls: IPURequest[] = [];
  let nextIndex = 0;
  return {
    calls,
    async complete(request: IPURequest): Promise<string> {
      calls.push(request);
      if (nextIndex >= responses.length) throw new Error(`假 ipu 没有预置响应（第 ${nextIndex + 1} 次调用）`);
      const response = responses[nextIndex];
      nextIndex += 1;
      return response;
    },
  };
}
