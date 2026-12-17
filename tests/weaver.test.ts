import assert from "node:assert/strict";
import test from "node:test";
import { weave } from "../src/weaver/weave.ts";
import type { IPU } from "../src/ipu/ipu.ts";

test("Weaver 记录 round state，并在工具结果后触发 post-exec hook", async () => {
  let round = 0;
  const ipu: IPU = {
    async complete() {
      return "unused";
    },
    async completeWithTools() {
      round += 1;
      if (round === 1) {
        return {
          content: "",
          reasoning: "先调工具",
          toolCalls: [{ id: "call-1", name: "echo", arguments: '{"text":"hi"}' }],
        };
      }
      return { content: "完成", reasoning: "", toolCalls: [] };
    },
  };
  const seen: string[] = [];
  const result = await weave(
    {
      ipu,
      invoker: {
        list: () => [{ name: "echo", description: "echo", parameters: {}, concurrencySafe: true }],
        invoke: async (_name, args) => ({ ok: true, text: String(args.text ?? "") }),
      },
      onToolResult: (event) => seen.push(`${event.name}:${event.text}`),
    },
    { legacyMessages: [{ role: "user", content: "开始" }] },
  );
  assert.equal(result.finalText, "完成");
  assert.equal(result.state.rounds, 2);
  assert.equal(result.state.finishReason, "stop");
  assert.deepEqual(seen, ["echo:hi"]);
});
