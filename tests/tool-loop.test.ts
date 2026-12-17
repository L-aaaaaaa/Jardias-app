import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tempCharacterDirectory } from "./support/temp-character.ts";
import { createSteppingClock } from "../src/common/clock.ts";
import type { PyramidPolicy } from "../src/data-shape/config.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";
import { createExperienceService } from "../src/plugins/experience-plugin.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createExperienceTools } from "../src/tool/experience-tools.ts";
import { createToolRegistry } from "../src/tool/registry.ts";
import { createToolService } from "../src/tool/tool-service.ts";
import { stripForeignToolMarkup } from "../src/ipu/tool-markup.ts";
import { buildToolCatalog, parseToolCall, runToolLoop, toIPUToolSchemas } from "../src/tool/tool-loop.ts";
import type { ToolInvoker } from "../src/tool/tool-loop.ts";
import type { IPU } from "../src/ipu/ipu.ts";

const policy: PyramidPolicy = { triggerRounds: 100, levelThreshold: 2, compressionRatio: 0.33, maxLevel: 3 };

function stubInvoker(calls: Array<{ name: string; args: Record<string, unknown> }>): ToolInvoker {
  return {
    list: () => [
      { name: "demo", description: "演示工具", parameters: { value: { type: "string", required: true } } },
    ],
    async invoke(name, args) {
      calls.push({ name, args });
      return { ok: true, text: `演示结果：${String(args.value)}` };
    },
  };
}

test("工具调用循环：先调工具，再基于结果作答", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const ipu = createFakeIPU([
    '```tool\n{"name":"demo","arguments":{"value":"甲"}}\n```',
    "最终回答：甲",
  ]);
  const result = await runToolLoop(
    { ipu, invoker: stubInvoker(calls) },
    { legacyMessages: [{ role: "user", content: "帮我查一下" }] },
  );
  assert.equal(result.finalText, "最终回答：甲");
  assert.equal(result.calls.length, 1);
  assert.equal(result.rounds, 2);
  assert.deepEqual(calls, [{ name: "demo", args: { value: "甲" } }]);
});

test("工具调用循环：contextTokens 取最后一次请求，累计 tokens 另算", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  let round = 0;
  const ipu = {
    async complete() {
      return "";
    },
    async completeWithTools() {
      round += 1;
      return round === 1
        ? {
            content: "",
            toolCalls: [{ id: "call-1", name: "demo", arguments: '{"value":"甲"}' }],
            usage: { inputTokens: 1000, outputTokens: 20 },
          }
        : {
            content: "最终回答",
            toolCalls: [],
            // 第二次请求把历史又发了一遍：上下文真实大小是 1200，累计是 2200。
            usage: { inputTokens: 1200, outputTokens: 30, cachedInputTokens: 900 },
          };
    },
  } as unknown as IPU;
  const result = await runToolLoop(
    { ipu, invoker: stubInvoker(calls) },
    { legacyMessages: [{ role: "user", content: "查一下" }] },
  );
  assert.equal(result.tokens?.inputTokens, 2200, "累计用量不变");
  assert.equal(result.contextTokens, 1200, "上下文占用只算最后一次请求");
  assert.equal(result.cachedContextTokens, 900, "缓存命中按最后一次请求算");
});

test("工具调用循环：格式错误会回灌纠正提示，不中断", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const ipu = createFakeIPU([
    "```tool\n{坏的 JSON}\n```",
    '```tool\n{"name":"demo","arguments":{"value":"乙"}}\n```',
    "最终回答：乙",
  ]);
  const result = await runToolLoop(
    { ipu, invoker: stubInvoker(calls) },
    { legacyMessages: [{ role: "user", content: "再来" }] },
  );
  assert.equal(result.finalText, "最终回答：乙");
  assert.equal(result.calls.length, 1);
  assert.equal(result.rounds, 3);
});

test("工具调用循环：调用次数达上限后停止", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const ipu = createFakeIPU([
    '```tool\n{"name":"demo","arguments":{"value":"1"}}\n```',
    '```tool\n{"name":"demo","arguments":{"value":"2"}}\n```',
    '```tool\n{"name":"demo","arguments":{"value":"3"}}\n```',
  ]);
  const result = await runToolLoop(
    { ipu, invoker: stubInvoker(calls), maxToolCalls: 2 },
    { legacyMessages: [{ role: "user", content: "一直调" }] },
  );
  assert.equal(result.calls.length, 2);
  assert.match(result.finalText, /上限 2 次/);
});

test("工具目录与解析：目录含所有工具，解析只认 tool 代码块", () => {
  const catalog = buildToolCatalog([
    { name: "demo", description: "演示", parameters: { value: { type: "string", required: true } } },
  ]);
  assert.match(catalog, /demo\(value（必填）\)/);
  assert.equal(parseToolCall("普通回答"), null);
  assert.deepEqual(parseToolCall('```tool\n{"name":"demo","arguments":{}}\n```'), {
    call: { name: "demo", arguments: {} },
  });
  assert.deepEqual(parseToolCall("```tool\n[]\n```"), { error: "工具调用必须是 JSON 对象" });
  assert.deepEqual(parseToolCall('```tool\n{"arguments":{}}\n```'), { error: "工具调用缺少 name" });
});

test("集成：模型通过 recall_topic 取回原文再作答", async () => {
  const directory = tempCharacterDirectory("jardias3-loop-");
  const clock = createSteppingClock("2026-08-03 11:41:12");
  const ipu = createFakeIPU([
    '```tool\n{"name":"recall_topic","arguments":{"time_ranges":[["2026-08-01 10:00:00","2026-08-01 10:00:30"]]}}\n```',
    "根据回忆，A1 说的是「A1」。",
  ]);
  const experience = createExperienceService({ characterDirectory: directory, policy, ipu, clock });
  experience.appendMessage({ role: "user", text: "A1", time: "2026-08-01 10:00:00" });
  experience.appendMessage({ role: "assistant", text: "a1", time: "2026-08-01 10:00:30" });

  const tools = createToolService({
    experienceOf: () => experience,
    registry: createToolRegistry(createExperienceTools()),
  });
  const result = await runToolLoop(
    {
      ipu,
      invoker: {
        list: () => tools.list("测试"),
        invoke: (name, args) => tools.invoke("测试", name, args),
      },
    },
    { legacyMessages: [{ role: "user", content: "你记得 A1 吗" }] },
  );
  assert.equal(result.finalText, "根据回忆，A1 说的是「A1」。");
  assert.equal(result.calls.length, 1);
  assert.equal(result.calls[0].call.name, "recall_topic");
  assert.match(result.calls[0].result.text, /A1/);
});

test("集成：宿主 + 对话服务走完整工具调用链路（模型自己调 recall_topic）", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-host-"));
  const name = "20261208-回路测试";
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(root, name), { recursive: true });
  const ipu = createFakeIPU([
    "```tool\n" + JSON.stringify({ name: "recall_topic", arguments: { time_ranges: [["2026-08-01 10:00:00", "2026-08-01 10:00:30"]] } }) + "\n```",
    "我记得，你说的是 A1。",
  ]);
  const host = createCharacterHost({
    rootDirectory: root,
    policy,
    ipu,
    clock: createSteppingClock("2026-08-03 11:41:12"),
  });
  const experience = host.experienceOf(name);
  experience.appendMessage({ role: "user", text: "A1", time: "2026-08-01 10:00:00" });
  experience.appendMessage({ role: "assistant", text: "a1", time: "2026-08-01 10:00:30" });
  const outcome = await host.chat.send({ name, text: "你记得 A1 吗" });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.reply, "我记得，你说的是 A1。");
  const history = experience.history();
  assert.equal(history.filter((message) => message.role === "user").length, 2);
  // 旧 assistant + 本轮工具调用 assistant + 最终回答 assistant
  assert.equal(history.filter((message) => message.role === "assistant").length, 3);
});


test("工具调用循环：模型吐原生工具标记时纠正并重试，不把它当回答", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const ipu = createFakeIPU([
    "<｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke name=\"list_directory\"></｜｜DSML｜｜ invoke></｜｜DSML｜｜ calls>",
    '```tool\n{"name":"demo","arguments":{"value":"丙"}}\n```',
    "最终回答：丙",
  ]);
  const result = await runToolLoop(
    { ipu, invoker: stubInvoker(calls) },
    { legacyMessages: [{ role: "user", content: "看看目录" }] },
  );
  assert.equal(result.finalText, "最终回答：丙");
  assert.equal(result.calls.length, 1);
});

test("最终回答清理：原生标记被剥掉，纯标记则给出说明", () => {
  assert.equal(stripForeignToolMarkup("这是正常回答"), "这是正常回答");
  assert.equal(
    stripForeignToolMarkup("<｜｜DSML｜｜ calls>  <- 未知格式\n这是真正要说的内容"),
    "这是真正要说的内容",
  );
  assert.match(stripForeignToolMarkup("<｜｜DSML｜｜ calls></｜｜DSML｜｜ calls>"), /无法识别的工具调用格式/);
});


test("原生工具调用：模型发 tool_calls 就执行并回灌，最后取 content", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  let round = 0;
  const nativeIPU = {
    async complete(): Promise<string> {
      throw new Error("原生路径不该走纯文本接口");
    },
    async completeWithTools(request: { messages: Array<{ role: string; toolCallId?: string }> }) {
      round += 1;
      if (round === 1) {
        return {
          content: "",
          toolCalls: [{ id: "call-1", name: "demo", arguments: '{"value":"丁"}' }],
        };
      }
      const toolMessage = request.messages.find((message) => message.role === "tool");
      assert.ok(toolMessage, "第二轮回灌里应该有 tool 消息");
      assert.equal(toolMessage.toolCallId, "call-1");
      return { content: "最终回答：丁", toolCalls: [] };
    },
  };
  const result = await runToolLoop({ ipu: nativeIPU, invoker: stubInvoker(calls) }, { legacyMessages: [{ role: "user", content: "走原生" }] });
  assert.equal(result.finalText, "最终回答：丁");
  assert.equal(result.calls.length, 1);
  assert.deepEqual(calls, [{ name: "demo", args: { value: "丁" } }]);
});

test("原生工具调用：参数不是合法 JSON 时不执行，把错误回灌给模型", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  let round = 0;
  const nativeIPU = {
    async complete(): Promise<string> {
      return "不该走到这里";
    },
    async completeWithTools() {
      round += 1;
      if (round === 1) return { content: "", toolCalls: [{ id: "call-1", name: "demo", arguments: "{坏的" }] };
      return { content: "明白了", toolCalls: [] };
    },
  };
  const result = await runToolLoop({ ipu: nativeIPU, invoker: stubInvoker(calls) }, { legacyMessages: [{ role: "user", content: "参数错" }] });
  assert.equal(result.finalText, "明白了");
  assert.equal(calls.length, 0);
  assert.match(result.calls[0].result.text, /参数不合法/);
});

test("工具声明转 JSON Schema：必填与类型都在", () => {
  const schemas = toIPUToolSchemas([
    { name: "demo", description: "演示", parameters: { value: { type: "string", required: true }, list: { type: "array" } } },
  ]);
  assert.equal(schemas[0].name, "demo");
  const parameters = schemas[0].parameters as { properties: Record<string, { type: string }>; required: string[] };
  assert.equal(parameters.properties.value.type, "string");
  assert.equal(parameters.properties.list.type, "array");
  assert.deepEqual(parameters.required, ["value"]);
});


test("工具次数用尽时，向模型要一次不带工具的最终回答", async () => {
  let round = 0;
  const ipu = {
    async complete(): Promise<string> {
      return "这是基于已有信息的总结";
    },
    async completeWithTools() {
      round += 1;
      return { content: "", toolCalls: [{ id: `call-${round}`, name: "demo", arguments: "{}" }] };
    },
  };
  const result = await runToolLoop(
    { ipu, invoker: stubInvoker([]), maxToolCalls: 1 },
    { legacyMessages: [{ role: "user", content: "一直调" }] },
  );
  assert.equal(result.calls.length, 1);
  assert.match(result.finalText, /总结/);
});

test("长尾工具：正文里的文本 tool 调用会被执行并按 [工具结果] 回灌", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  let round = 0;
  const ipu: IPU = {
    async complete() {
      return "不该走到这里";
    },
    async completeWithTools(request) {
      round += 1;
      if (round === 1) {
        return {
          content: '我先查一下：\n```tool\n{"name":"demo","arguments":{"value":"甲"}}\n```',
          reasoning: "",
          toolCalls: [],
        };
      }
      assert.ok(
        request.messages.some((message) => message.role === "user" && message.content.includes("[工具结果：demo]")),
        "文本调用的结果要回灌给模型",
      );
      return { content: "查完了：甲", reasoning: "", toolCalls: [] };
    },
  };
  const result = await runToolLoop(
    { ipu, invoker: stubInvoker(calls) },
    { legacyMessages: [{ role: "user", content: "查一下" }] },
  );
  assert.equal(result.finalText, "查完了：甲");
  assert.deepEqual(calls, [{ name: "demo", args: { value: "甲" } }]);
  assert.equal(result.rounds, 2);
});
