import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createopenaiIPU } from "../src/ipu/openai-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import type { TurnEvent } from "../src/server/chat.ts";

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

function fakeFetch(chunks: string[]) {
  return (async () => ({ ok: true, body: streamOf(chunks), text: async () => "" })) as unknown as typeof fetch;
}

test("流式解析：正文增量按到达顺序回调，跨块也能拼起来", async () => {
  const ipu = createopenaiIPU({
    baseUrl: "https://example.invalid/v1",
    apiKey: "k",
    model: "m",
    fetchImpl: fakeFetch([
      'data: {"choices":[{"delta":{"content":"青"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"鸟"}}]}\n' + '\n',
      "data: [DONE]\n\n",
    ]),
  });
  const deltas: string[] = [];
  const text = await ipu.streamText!({ purpose: "chat", prompt: "说" }, (delta) => deltas.push(delta));
  assert.equal(text, "青鸟");
  assert.deepEqual(deltas, ["青", "鸟"]);
});

test("流式解析：分块的 tool_calls 参数会拼成完整 JSON", async () => {
  const ipu = createopenaiIPU({
    baseUrl: "https://example.invalid/v1",
    apiKey: "k",
    model: "m",
    fetchImpl: fakeFetch([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"recall_topic","arguments":"{\\"time_ranges\\":"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"[]}"}}]}}]}\n\n',
      "data: [DONE]\n\n",
    ]),
  });
  const result = await ipu.streamTools!(
    { purpose: "chat", messages: [{ role: "user", content: "回忆" }], tools: [{ name: "recall_topic", description: "召回", parameters: {} }] },
    () => undefined,
  );
  assert.equal(result.toolCalls.length, 1);
  assert.equal(result.toolCalls[0].name, "recall_topic");
  assert.deepEqual(JSON.parse(result.toolCalls[0].arguments), { time_ranges: [] });
});

test("对话服务：流式时先推 turn/delta，再以 turn/end 收尾", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-stream-"));
  const streamingIPU: IPU = {
    async complete() {
      return "整段回复";
    },
    async streamTools(_request, onDelta) {
      onDelta("逐");
      onDelta("字");
      return { content: "逐字", toolCalls: [] };
    },
  };
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu: streamingIPU,
    clock: createSteppingClock("2026-12-08 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "流式测试", systemPrompt: "你是流式测试角色。" });

  const events: TurnEvent[] = [];
  const outcome = await host.chat.send({ name: "流式测试", text: "说两个字" }, (event) => events.push(event));

  assert.equal(outcome.ok, true);
  const deltas = events.filter((event) => event.kind === "turn/delta");
  assert.deepEqual(
    deltas.map((event) => (event.kind === "turn/delta" ? event.text : "")),
    ["逐", "字"],
  );
  assert.equal(events[events.length - 1].kind, "turn/end");
});


test("流式解析：reasoning_content 单独回调，不混进正文", async () => {
  const ipu = createopenaiIPU({
    baseUrl: "https://example.invalid/v1",
    apiKey: "k",
    model: "m",
    fetchImpl: fakeFetch([
      'data: {"choices":[{"delta":{"reasoning_content":"先想"}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning_content":"一想"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"答案"}}]}\n\n',
      "data: [DONE]\n\n",
    ]),
  });
  const reasoning: string[] = [];
  const deltas: string[] = [];
  const text = await ipu.streamText!({ purpose: "chat", prompt: "问" }, (delta) => deltas.push(delta), (delta) => reasoning.push(delta));
  assert.equal(text, "答案");
  assert.equal(reasoning.join(""), "先想一想");
  assert.deepEqual(deltas, ["答案"]);
});

test("对话服务：推理与分项用量都通过事件推出", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-stream-"));
  const ipu: IPU = {
    async complete() {
      return "整段回复";
    },
    async streamTools(_request, onDelta, onReasoning) {
      onReasoning?.("先分析一下问题");
      onDelta("答");
      onDelta("案");
      return { content: "答案", reasoning: "先分析一下问题", toolCalls: [] };
    },
  };
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-08 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "推理测试", systemPrompt: "你是推理测试角色。" });

  const events: TurnEvent[] = [];
  await host.chat.send({ name: "推理测试", text: "说说看" }, (event) => events.push(event));

  const reasoning = events.filter((event) => event.kind === "turn/reasoning");
  assert.equal(reasoning.length, 1);
  const usage = events.find((event) => event.kind === "turn/usage");
  assert.ok(usage && usage.kind === "turn/usage");
  assert.ok(usage.usage.totalIcp > 0);
  assert.ok(usage.usage.reasoningIcp > 0);
  assert.ok(usage.usage.answerIcp > 0);
});
