import assert from "node:assert/strict";
import { test } from "node:test";
import type { IPU } from "../src/ipu/ipu.ts";
import { runToolLoop } from "../src/weaver/tool-loop.ts";
import type { ToolInvoker } from "../src/weaver/tool-loop.ts";

function twoCallIPU(): IPU {
  let round = 0;
  return {
    async complete() {
      return "";
    },
    async completeWithTools() {
      round += 1;
      if (round === 1) {
        return {
          content: "",
          toolCalls: [
            { id: "call-1", name: "write", arguments: '{"value":"1"}' },
            { id: "call-2", name: "write", arguments: '{"value":"2"}' },
          ],
        };
      }
      return { content: "完成", toolCalls: [] };
    },
  } as unknown as IPU;
}

function invoker(concurrencySafe: boolean, starts: string[], ends: string[]): ToolInvoker {
  return {
    list: () => [
      { name: "write", description: "写", parameters: {}, concurrencySafe },
    ],
    async invoke(name, args) {
      starts.push(String(args.value));
      await new Promise((resolve) => setTimeout(resolve, 15));
      ends.push(String(args.value));
      return { ok: true, text: `结果 ${String(args.value)}` };
    },
  };
}

test("Weaver 契约：非并发安全工具按声明顺序串行，结果按原顺序回灌", async () => {
  const starts: string[] = [];
  const ends: string[] = [];
  const result = await runToolLoop(
    { ipu: twoCallIPU(), invoker: invoker(false, starts, ends) },
    { legacyMessages: [{ role: "user", content: "写两个" }] },
  );
  assert.deepEqual(starts, ["1", "2"]);
  assert.deepEqual(ends, ["1", "2"]);
  assert.deepEqual(result.transcript[0].results.map((item) => item.id), ["call-1", "call-2"]);
});

test("Weaver 契约：并发安全工具同一轮并行，结果仍按 call 顺序", async () => {
  const starts: string[] = [];
  const ends: string[] = [];
  const result = await runToolLoop(
    { ipu: twoCallIPU(), invoker: invoker(true, starts, ends) },
    { legacyMessages: [{ role: "user", content: "读两个" }] },
  );
  assert.deepEqual(starts, ["1", "2"], "两个调用都应先启动");
  assert.deepEqual(ends.sort(), ["1", "2"]);
  assert.deepEqual(result.transcript[0].results.map((item) => item.id), ["call-1", "call-2"]);
});

test("Weaver 契约：每次模型请求有 step/start → step/end，成功标记 ok", async () => {
  const events: Array<{ kind: string; round?: number; ok?: boolean }> = [];
  const ipu = {
    async complete() {
      return "最终回答";
    },
  } as unknown as IPU;
  await runToolLoop(
    {
      ipu,
      invoker: { list: () => [], invoke: async () => ({ ok: true, text: "" }) },
      onEvent: (event) => events.push(event as { kind: string; round?: number; ok?: boolean }),
    },
    { legacyMessages: [{ role: "user", content: "答一句" }] },
  );
  assert.deepEqual(
    events.filter((event) => event.kind.startsWith("step/")),
    [
      { kind: "step/start", round: 1 },
      { kind: "step/end", round: 1, ok: true },
    ],
  );
});
