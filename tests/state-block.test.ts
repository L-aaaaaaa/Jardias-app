import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tempCharacterDirectory } from "./support/temp-character.ts";
import { createSteppingClock } from "../src/common/clock.ts";
import type { PyramidPolicy } from "../src/data-shape/config.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";
import { createExperienceService } from "../src/plugins/experience-plugin.ts";
import { renderStateText } from "../src/experience/state-store.ts";
import { characterRuntimePathOf } from "../src/character/character-paths.ts";

const policy: PyramidPolicy = { triggerRounds: 100, levelThreshold: 2, compressionRatio: 0.33, maxLevel: 3 };

function createService() {
  const directory = tempCharacterDirectory("jardias3-state-");
  const ipu = createFakeIPU(["好的", "好的"]);
  const service = createExperienceService({
    characterDirectory: directory,
    policy,
    ipu,
    clock: createSteppingClock("2026-12-08 10:00:00"),
    systemPrompt: "你是状态测试角色。",
  });
  return { directory, ipu, service };
}

test("块 2：框架自动写结构化状态，并且下一轮真的进上下文", async () => {
  const { directory, ipu, service } = createService();
  await service.runTurn({ userText: "第一句", systemPrompt: "你是状态测试角色。" });
  const state = service.state();
  assert.ok(existsSync(characterRuntimePathOf(directory, "state.json")));
  assert.ok(state.lastRound !== null);
  assert.ok(state.cumulative.totalIcp > 0);

  const markdown = readFileSync(join(directory, "experience.md"), "utf8");
  assert.match(markdown, /# 状态/);
  assert.match(markdown, /上轮消耗/);
  assert.match(markdown, /累计消耗/);

  await service.runTurn({ userText: "继续", systemPrompt: "你是状态测试角色。" });
  const sent = ipu.calls[1].messages ?? [];
  assert.ok(
    sent.some((message) => message.content.includes("上轮消耗")),
    "状态应该在发给模型的上下文里",
  );
});

test("块 2：没有回合时是「暂无」", () => {
  const { service } = createService();
  const markdown = service.persist({ systemPrompt: "你是状态测试角色。", userMessage: null });
  assert.match(markdown, /# 状态\n\n（暂无状态数据）/);
  assert.equal(service.state().lastRound, null);
});

test("块 3：上下文预算写进状态文本", () => {
  const text = renderStateText({
    lastRound: {
      at: "2026-12-12 13:50:00",
      inputIcp: 100,
      reasoningIcp: 0,
      answerIcp: 10,
      totalIcp: 110,
    },
    cumulative: { inputIcp: 100, reasoningIcp: 0, answerIcp: 10, totalIcp: 110 },
    context: {
      usedTokens: 425819,
      limitTokens: 1000000,
      percent: 0.425819,
      at: "2026-12-12 13:50:00",
    },
    updatedAt: "2026-12-12 13:50:00",
  });
  assert.match(text, /上下文/);
  assert.match(text, /425,819/);
  assert.match(text, /42\.6%/);
});

test("块 3：请求前用当前帧估算，并保留上轮实测", () => {
  const text = renderStateText({
    lastRound: {
      at: "2026-12-12 13:50:00",
      inputIcp: 100,
      reasoningIcp: 0,
      answerIcp: 10,
      totalIcp: 110,
    },
    cumulative: { inputIcp: 100, reasoningIcp: 0, answerIcp: 10, totalIcp: 110 },
    context: {
      usedTokens: 245705,
      limitTokens: 1000000,
      percent: 0.245705,
      at: "2026-12-12 13:50:00",
    },
    updatedAt: "2026-12-12 13:50:00",
  }, {
    usedTokens: 14800,
    limitTokens: 1000000,
    percent: 0.0148,
    estimated: true,
  });
  assert.match(text, /本轮请求（按已拼上下文估算）/);
  assert.match(text, /14,800/);
  assert.match(text, /上轮实测 245,705/);
});
