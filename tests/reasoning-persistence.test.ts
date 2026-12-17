import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tempCharacterDirectory } from "./support/temp-character.ts";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createExperienceService } from "../src/plugins/experience-plugin.ts";

test("思考落库：带工具轮的回合把 reasoning 挂在最终回复上", async () => {
  const directory = tempCharacterDirectory("jardias3-reasoning-");
  const service = createExperienceService({
    characterDirectory: directory,
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-13 11:20:00"),
    systemPrompt: "你是测试员。",
  });
  await service.runTurn({
    userText: "先查一下再回答",
    systemPrompt: "你是测试员。",
    generate: (async () => ({
      text: "最终回答",
      reasoning: "先看工具结果再回答",
      transcript: [
        {
          assistantText: "",
          toolCalls: [{ id: "call-1", name: "read_file", arguments: "{}" }],
          results: [{ id: "call-1", name: "read_file", text: "文件内容" }],
        },
      ],
    })) as never,
  });
  const history = service.history();
  const final = [...history].reverse().find((message) => message.role === "assistant" && message.text === "最终回答");
  assert.ok(final, "应有最终回复");
  assert.equal(final.reasoning, "先看工具结果再回答");
  const firstToolRound = history.find((message) => message.role === "assistant" && message.toolCalls?.length);
  assert.equal(firstToolRound?.reasoning, undefined, "思考不应只挂在空工具轮上");
});

test("思考落库：审批/工具等待期间流式 reasoning 也写进历史", async () => {
  const directory = tempCharacterDirectory("jardias3-reasoning-live-");
  const service = createExperienceService({
    characterDirectory: directory,
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-13 11:30:00"),
    systemPrompt: "你是测试员。",
  });
  await service.runTurn({
    userText: "先写再答",
    systemPrompt: "你是测试员。",
    generate: (async (_frame: unknown, onReasoning: (delta: string) => void, _signal: unknown, onEvent: (event: unknown) => void) => {
      onReasoning("流式思考");
      onEvent({ kind: "tool/call", id: "call-live", name: "write_file", arguments: {}, assistantText: "中间说明" });
      onEvent({ kind: "tool/result", id: "call-live", name: "write_file", text: "已写入" });
      return {
        text: "最终回答",
        reasoning: "流式思考",
        transcript: [
          {
            assistantText: "中间说明",
            toolCalls: [{ id: "call-live", name: "write_file", arguments: "{}" }],
            results: [{ id: "call-live", name: "write_file", text: "已写入" }],
          },
        ],
      };
    }) as never,
  });
  const history = service.history();
  const toolRound = history.find((message) => message.role === "assistant" && message.toolCalls?.some((call) => call.id === "call-live"));
  assert.equal(toolRound?.reasoning, "流式思考");
  assert.equal(toolRound?.text, "中间说明");
  assert.equal(history.filter((message) => message.role === "assistant" && message.text === "中间说明").length, 1);
  assert.equal(history.filter((message) => message.role === "tool" && message.toolCallId === "call-live").length, 1);
  const final = [...history].reverse().find((message) => message.role === "assistant" && message.text === "最终回答");
  assert.equal(final?.reasoning, undefined, "工具轮已保存思考，最终回复不再重复");
});

test("思考落库：多工具轮只保存每轮新增 reasoning，不累计重复", async () => {
  const directory = tempCharacterDirectory("jardias3-reasoning-dedupe-");
  const service = createExperienceService({
    characterDirectory: directory,
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-13 17:00:00"),
    systemPrompt: "你是测试员。",
  });
  await service.runTurn({
    userText: "连续两个工具",
    systemPrompt: "你是测试员。",
    generate: (async (_frame: unknown, onReasoning: (delta: string) => void, _signal: unknown, onEvent: (event: unknown) => void) => {
      onReasoning("完整思考");
      onEvent({ kind: "tool/call", id: "call-1", name: "read_file", arguments: {}, assistantText: "第一轮" });
      onEvent({ kind: "tool/result", id: "call-1", name: "read_file", text: "A" });
      onEvent({ kind: "tool/call", id: "call-2", name: "read_file", arguments: {}, assistantText: "第二轮" });
      onEvent({ kind: "tool/result", id: "call-2", name: "read_file", text: "B" });
      return {
        text: "完成",
        reasoning: "完整思考",
        transcript: [
          { assistantText: "第一轮", toolCalls: [{ id: "call-1", name: "read_file", arguments: "{}" }], results: [{ id: "call-1", name: "read_file", text: "A" }] },
          { assistantText: "第二轮", toolCalls: [{ id: "call-2", name: "read_file", arguments: "{}" }], results: [{ id: "call-2", name: "read_file", text: "B" }] },
        ],
      };
    }) as never,
  });
  const history = service.history();
  const reasoningMessages = history.filter((message) => message.role === "assistant" && message.reasoning);
  assert.equal(reasoningMessages.length, 1, "整个回合只应保留一份思考");
  assert.equal(reasoningMessages[0]?.reasoning, "完整思考");
});
