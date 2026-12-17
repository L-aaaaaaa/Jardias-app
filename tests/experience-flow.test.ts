import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tempCharacterDirectory } from "./support/temp-character.ts";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { ExperienceDocument } from "../src/data-shape/experience.ts";
import { assembleMessages } from "../src/experience/assemble-messages.ts";
import { computeCoverage } from "../src/experience/coverage.ts";
import { createExperienceStore } from "../src/experience/experience-store.ts";
import { createHistoryStore } from "../src/experience/history-store.ts";
import { renderExperience } from "../src/experience/render-experience.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";
import { createExperienceService } from "../src/plugins/experience-plugin.ts";

test("端到端：追加历史 → 渲染经验文档 → 落盘 → 读回 → 拼装消息", () => {
  const directory = tempCharacterDirectory("jardias3-flow-");
  const historyStore = createHistoryStore(join(directory, "history.json"));
  const experienceStore = createExperienceStore(join(directory, "experience.md"));

  historyStore.append({ role: "user", text: "测试对话 1", time: "2026-07-29 22:43:55" });
  historyStore.append({ role: "assistant", text: "连接正常", time: "2026-07-29 22:44:11" });
  historyStore.append({ role: "user", text: "测试对话 2", time: "2026-07-29 22:44:30" });

  const history = historyStore.readAll();
  const coverage = computeCoverage({ summaries: [], history });
  const document: ExperienceDocument = {
    systemPrompt: "你是测试员，说话简洁。",
    state: "- 正在做端到端测试",
    timeline: coverage.injected,
    topics: [],
    documents: [],
    recent: coverage.recent,
    transient: [],
    userMessage: "我们继续",
  };

  const markdown = renderExperience(document);
  experienceStore.write(markdown);
  assert.equal(experienceStore.read(), markdown);

  const messages = assembleMessages(experienceStore.read() as string);
  assert.equal(messages.length, 5);
  assert.match(messages[0].content, /你是测试员/);
  assert.match(messages[1].content, /测试对话 1[\s\S]*连接正常[\s\S]*测试对话 2/);
  assert.match(messages[2].content, /# 临时工具/);
  assert.match(messages[3].content, /# 状态[\s\S]*正在做端到端测试/);
  assert.match(messages[4].content, /我们继续/);
});

test("端到端：重渲染幂等，界面与文件同源", () => {
  const directory = tempCharacterDirectory("jardias3-flow-");
  const historyStore = createHistoryStore(join(directory, "history.json"));
  const experienceStore = createExperienceStore(join(directory, "experience.md"));
  historyStore.append({ role: "user", text: "一句话", time: "2026-07-29 22:43:55" });

  function build(): ExperienceDocument {
    const history = historyStore.readAll();
    const coverage = computeCoverage({ summaries: [], history });
    return {
      systemPrompt: "身份",
      state: "",
      timeline: coverage.injected,
      topics: [],
      documents: [],
      recent: coverage.recent,
      transient: [],
      userMessage: null,
    };
  }

  experienceStore.write(renderExperience(build()));
  const first = experienceStore.read();
  experienceStore.write(renderExperience(build()));
  assert.equal(experienceStore.read(), first);
});

test("状态真的发给模型，并且排在近期历史之后", async () => {
  const directory = tempCharacterDirectory("jardias3-state-");
  const ipu = createFakeIPU(["收到。", "收到。"]);
  const service = createExperienceService({
    characterDirectory: directory,
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-09 10:00:00"),
    systemPrompt: "你是测试员。",
  });
  await service.runTurn({ userText: "第一句", systemPrompt: "你是测试员。" });
  await service.runTurn({ userText: "继续", systemPrompt: "你是测试员。" });

  const messages = ipu.calls[1]?.messages ?? [];
  const historyIndex = messages.findIndex((message) => message.content.includes("## 近期对话原文"));
  const stateIndex = messages.findIndex((message) => message.content.includes("**上轮消耗**"));
  assert.ok(historyIndex >= 0, "应有一段历史消息");
  assert.ok(stateIndex > historyIndex, "状态必须排在历史之后");
  assert.equal(messages[stateIndex]?.role, "user");
  const currentIndex = messages.findIndex((message) => message.content.includes("# 本次用户消息"));
  assert.ok(currentIndex > stateIndex, "状态必须排在本轮用户消息之前");
});
