/**
 * 回声 ipu：接真实模型之前，用来把整条链路跑通的确定性实现。
 *
 * 注意：它不假装聪明——聊天就复述一句，摘要是固定的极短串。
 * 这样一旦压缩比校验失败，是真实失败，不会被"看起来像摘要"掩盖。
 */

import type { IPU, IPURequest } from "./ipu.ts";

function lastLine(text: string): string {
  const lines = text.split("\n").filter((line) => line.trim().length > 0);
  return lines[lines.length - 1] ?? "";
}

export function createEchoIPU(): IPU {
  return {
    async complete(request: IPURequest): Promise<string> {
      if (request.purpose.startsWith("distill")) return "摘";
      const source = request.messages
        ? lastLine(request.messages[request.messages.length - 1]?.content ?? "")
        : lastLine(request.prompt ?? "");
      return `收到。你说的是「${source.slice(0, 30)}」。这是回声 ipu 的演示回复，接上真实模型后会换成模型输出。`;
    },
  };
}
