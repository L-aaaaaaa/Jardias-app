import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import type { IPU, IPUToolRequest } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createSubagentTools } from "../src/tool/subagent-tools.ts";
import type { ToolSummary } from "../src/tool/registry.ts";

function subagentIPU(delayMilliseconds = 0): IPU {
  return {
    async complete() {
      return "x";
    },
    async completeWithTools(request: IPUToolRequest) {
      if (delayMilliseconds > 0) await new Promise((resolve) => setTimeout(resolve, delayMilliseconds));
      const task = request.messages[request.messages.length - 1]?.content ?? "";
      return { content: `完成：${task.slice(0, 20)}`, reasoning: "", toolCalls: [] };
    },
  };
}

test("子代理：独立上下文返回结果，父历史不变", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-subagent-"));
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-09 09:00:00"),
    workspaceDirectory: join(root, "workspace"),
    subagentIPU: subagentIPU(),
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const before = host.experienceOf("甲").history().length;
  const result = await host.tools.invoke("甲", "spawn_subagent", { task: "读一下 README 并总结", tools: [] });
  assert.equal(result.ok, true);
  assert.match(result.text, /完成：/);
  assert.equal(host.experienceOf("甲").history().length, before, "子代理不写父历史");

  const many = await host.tools.invoke("甲", "spawn_subagent", { tasks: ["任务一", "任务二", "任务三"], tools: [] });
  assert.equal(many.ok, true);
  const text = many.text;
  assert.ok(text.indexOf("任务一") < text.indexOf("任务二"));
  assert.ok(text.indexOf("任务二") < text.indexOf("任务三"));

  const multi = await host.tools.invoke("甲", "spawn_subagent", { tasks: ["一", "二", "三", "四", "五"] });
  assert.equal(multi.ok, false);
  assert.match(multi.text, /最多 4 个子代理/);
});

test("子代理：并发超过上限时明确拒绝", async () => {
  const tools: ToolSummary[] = [];
  const subagent = createSubagentTools({
    ipu: subagentIPU(40),
    listTools: () => tools,
    invoke: async () => ({ ok: true, text: "" }),
    maxConcurrent: 2,
  });
  const spawn = subagent.find((tool) => tool.name === "spawn_subagent")!;
  const context = { characterName: "甲", experience: {} as never };
  const outcomes = await Promise.all([
    spawn.invoke(context, { task: "一", tools: [] }),
    spawn.invoke(context, { task: "二", tools: [] }),
    spawn.invoke(context, { task: "三", tools: [] }),
  ]);
  assert.equal(outcomes.filter((outcome) => outcome.ok).length, 2);
  assert.equal(outcomes.filter((outcome) => !outcome.ok).length, 1);
  assert.match(outcomes.find((outcome) => !outcome.ok)?.text ?? "", /并发已达上限/);
});

test("子代理：工具调用携带父回合的 signal 与 callId", async () => {
  let round = 0;
  const ipu: IPU = {
    async complete() {
      return "";
    },
    async completeWithTools() {
      round += 1;
      if (round === 1) {
        return {
          content: "",
          reasoning: "",
          toolCalls: [{ id: "sub-call-1", name: "demo", arguments: "{}" }],
        };
      }
      return { content: "完成", reasoning: "", toolCalls: [] };
    },
  };
  const seen: Array<{ signal?: AbortSignal; callId?: string }> = [];
  const tools = createSubagentTools({
    ipu,
    listTools: () => [{ name: "demo", description: "演示", parameters: {} }],
    invoke: async (_name, _tool, _args, _emit, signal, callId) => {
      seen.push({ signal, callId });
      return { ok: true, text: "结果" };
    },
  });
  const spawn = tools.find((tool) => tool.name === "spawn_subagent")!;
  const controller = new AbortController();
  const result = await spawn.invoke(
    { characterName: "甲", experience: {} as never, signal: controller.signal },
    { task: "调用工具", tools: ["demo"] },
  );
  assert.equal(result.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].signal, controller.signal);
  assert.equal(seen[0].callId, "sub-call-1");
});
