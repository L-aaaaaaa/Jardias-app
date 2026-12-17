import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tempCharacterDirectory } from "./support/temp-character.ts";
import { createSteppingClock } from "../src/common/clock.ts";
import type { PyramidPolicy } from "../src/data-shape/config.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createExperienceService } from "../src/plugins/experience-plugin.ts";

const policy: PyramidPolicy = { triggerRounds: 100, levelThreshold: 2, compressionRatio: 0.33, maxLevel: 3 };

function createService(ipu: IPU, directory: string) {
  return createExperienceService({
    characterDirectory: directory,
    policy,
    ipu,
    clock: createSteppingClock("2026-12-08 09:00:00"),
    systemPrompt: "你是测试角色。",
  });
}

test("回合失败时，用户消息仍然落库并出现在块 2", async () => {
  const directory = tempCharacterDirectory("jardias3-durable-");
  const failingIPU: IPU = {
    async complete() {
      throw new Error("模型挂了");
    },
  };
  const service = createService(failingIPU, directory);
  await assert.rejects(service.runTurn({ userText: "先说一句重要的话", systemPrompt: "你是测试角色。" }), /模型挂了/);

  const history = service.history();
  assert.equal(history.length, 1);
  assert.equal(history[0].role, "user");
  assert.equal(history[0].text, "先说一句重要的话");

  const markdown = service.persist({ systemPrompt: "你是测试角色。", userMessage: null });
  assert.match(markdown, /先说一句重要的话/);
});

test("成功回合：用户消息只出现一次，当轮不重复进原文区", async () => {
  const directory = tempCharacterDirectory("jardias3-durable-");
  const ipu = createFakeIPU(["收到。"]);
  const service = createService(ipu, directory);

  const result = await service.runTurn({ userText: "只此一句", systemPrompt: "你是测试角色。" });
  assert.equal(result.reply, "收到。");

  const history = service.history();
  assert.deepEqual(
    history.map((message) => message.role),
    ["user", "assistant"],
  );

  // 模型这一轮收到的消息里，这句话只能出现一次（块 3），不能同时出现在块 2
  const seen = ipu.calls[0].messages ?? [];
  const carrying = seen.filter((message) => message.content.includes("只此一句"));
  assert.equal(carrying.length, 1);
  assert.match(carrying[0].content, /^# 本次用户消息/);
  assert.match(carrying[0].content, /t_sent=\d+ms/);
  assert.match(carrying[0].content, /```text\n只此一句\n```/);

  const markdown = service.persist({ systemPrompt: "你是测试角色。", userMessage: null });
  const occurrences = markdown.split("只此一句").length - 1;
  assert.equal(occurrences, 1);
});

