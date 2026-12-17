import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tempCharacterDirectory } from "./support/temp-character.ts";
import { createSystemClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createExperienceService } from "../src/plugins/experience-plugin.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { runToolLoop } from "../src/tool/tool-loop.ts";

test("工具循环：服务端搜索会作为事件推给界面", async () => {
  const ipu: IPU = {
    async complete() {
      return "x";
    },
    async completeWithTools() {
      return {
        content: "答案",
        reasoning: "",
        toolCalls: [],
        serverSearches: [{ query: "上海天气", results: [{ title: "天气页", url: "https://example.com" }] }],
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    },
  };
  const events: Array<Record<string, unknown>> = [];
  const result = await runToolLoop(
    {
      ipu,
      invoker: { list: () => [], invoke: async () => ({ ok: true, text: "" }) },
      onEvent: (event) => events.push(event as unknown as Record<string, unknown>),
    },
    { legacyMessages: [{ role: "user", content: "查天气" }] },
  );
  assert.equal(result.finalText, "答案");
  const searchEvent = events.find((event) => event.kind === "search/results");
  assert.ok(searchEvent, "应有搜索事件");
  const searches = searchEvent?.searches as Array<{ query: string }>;
  assert.equal(searches[0].query, "上海天气");
});

test("服务端搜索：结果落进历史，刷新后可从轨迹/历史回看", async () => {
  const directory = tempCharacterDirectory("jardias3-search-history-");
  const service = createExperienceService({
    characterDirectory: directory,
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSystemClock(),
  });
  await service.runTurn({
    systemPrompt: "你是助手。",
    userText: "查天气",
    generate: async () => ({
      text: "今天有雨。",
      transcript: [],
      serverSearches: [
        { query: "上海天气", results: [{ title: "天气页", url: "https://example.com/weather" }] },
      ],
    }),
  });
  const last = service.history().at(-1);
  assert.equal(last?.role, "assistant");
  assert.deepEqual(last?.serverSearches, [
    { query: "上海天气", results: [{ title: "天气页", url: "https://example.com/weather" }] },
  ]);
});
