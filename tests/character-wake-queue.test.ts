import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

test("三源排队：用户消息、时策、角色消息同时到达同一角色时按入队顺序处理", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-character-queue-"));
  const clock = createSteppingClock("2026-12-17 21:00:00");
  const ipu: IPU = {
    async complete() {
      return "收到";
    },
    async completeWithTools() {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return {
        content: "收到",
        toolCalls: [],
        usage: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5 },
        finishReason: "stop",
      };
    },
  };
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu,
    clock,
    workspaceDirectory: join(root, "workspace"),
  });
  mkdirSync(join(root, "workspace"), { recursive: true });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  host.createCharacter({ name: "乙", systemPrompt: "你是乙。" });
  host.scheduler.add({
    characterName: "乙",
    label: "时策提醒",
    timestamps: ["2026-12-17 21:00:00"],
  });

  const user = host.chat.send({ name: "乙", text: "用户消息" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const tick = host.scheduler.tick(clock.now());
  await new Promise((resolve) => setTimeout(resolve, 10));
  const character = host.tools.invoke("甲", "send_to_character", {
    target: "乙",
    message: "角色消息",
  });

  const [userResult, fired, characterResult] = await Promise.all([user, tick, character]);
  assert.equal(userResult.ok, true);
  assert.equal(fired.length, 1);
  assert.equal(characterResult.ok, true);

  const userTexts = host.reader.history("乙")
    .filter((message) => message.role === "user")
    .map((message) => message.text);
  assert.equal(userTexts.length, 3);
  assert.equal(userTexts[0], "用户消息");
  assert.match(userTexts[1] ?? "", /【时策任务触发/);
  assert.match(userTexts[2] ?? "", /\[来自 甲 的消息\]\n角色消息/);
});

test("忙碌时多条角色消息排队，全部收到回复", async () => {
  const host = createQueueHost();
  for (const name of ["甲", "乙", "丙"]) {
    host.createCharacter({ name, systemPrompt: `你是${name}。` });
  }
  const user = host.chat.send({ name: "乙", text: "占用" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const first = host.tools.invoke("甲", "send_to_character", { target: "乙", message: "甲的消息" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const second = host.tools.invoke("丙", "send_to_character", { target: "乙", message: "丙的消息" });

  const [userResult, firstResult, secondResult] = await Promise.all([user, first, second]);
  assert.equal(userResult.ok, true);
  assert.equal(firstResult.ok, true);
  assert.equal(secondResult.ok, true);
  const userTexts = host.reader.history("乙")
    .filter((message) => message.role === "user")
    .map((message) => message.text);
  assert.deepEqual(userTexts, [
    "占用",
    "[来自 甲 的消息]\n甲的消息",
    "[来自 丙 的消息]\n丙的消息",
  ]);
});

test("A 忙碌时 B 的消息排队，A 的当前回合结束后再处理", async () => {
  const host = createQueueHost();
  for (const name of ["甲", "乙"]) {
    host.createCharacter({ name, systemPrompt: `你是${name}。` });
  }
  const user = host.chat.send({ name: "甲", text: "占用" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const message = host.tools.invoke("乙", "send_to_character", { target: "甲", message: "乙的消息" });

  const [userResult, messageResult] = await Promise.all([user, message]);
  assert.equal(userResult.ok, true);
  assert.equal(messageResult.ok, true);
  const userTexts = host.reader.history("甲")
    .filter((item) => item.role === "user")
    .map((item) => item.text);
  assert.deepEqual(userTexts, ["占用", "[来自 乙 的消息]\n乙的消息"]);
});

function createQueueHost() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-character-queue-"));
  const ipu: IPU = {
    async complete() {
      return "收到";
    },
    async completeWithTools() {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return {
        content: "收到",
        toolCalls: [],
        usage: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5 },
        finishReason: "stop",
      };
    },
  };
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-17 21:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  mkdirSync(join(root, "workspace"), { recursive: true });
  return host;
}
