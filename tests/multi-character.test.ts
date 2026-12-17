import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import type { PyramidPolicy } from "../src/data-shape/config.ts";
import { createCharacter } from "../src/multi-character/character.ts";
import type { Character } from "../src/multi-character/character.ts";
import { createCharacterRegistry } from "../src/multi-character/character-registry.ts";
import type { TurnRequest } from "../src/multi-character/character-runner.ts";
import { deliver, MAX_HOP } from "../src/multi-character/delivery.ts";
import { sendToCharacter } from "../src/multi-character/send-to-character.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";

const policy: PyramidPolicy = { triggerRounds: 100, levelThreshold: 2, compressionRatio: 0.33, maxLevel: 3 };

function createFixture(options: { replies: string[] }) {
  const root = mkdtempSync(join(tmpdir(), "jardias3-multi-"));
  const clock = createSteppingClock("2026-12-08 09:00:00");
  const ipu = createFakeIPU([]);
  const seen: TurnRequest[] = [];
  let replyIndex = 0;
  const responder = {
    async turn(request: TurnRequest): Promise<void> {
      seen.push(request);
      const reply = options.replies[replyIndex] ?? `回执 ${replyIndex + 1}`;
      replyIndex += 1;
      request.character.experience.appendMessage({ role: "assistant", text: reply, time: clock.now() });
    },
  };
  const registry = createCharacterRegistry({ responder, clock });
  const alpha = createCharacter({ name: "A", directory: join(root, "A"), systemPrompt: "你是 A", policy, ipu, clock });
  const beta = createCharacter({ name: "B", directory: join(root, "B"), systemPrompt: "你是 B", policy, ipu, clock });
  registry.add(alpha);
  registry.add(beta);
  return { root, clock, registry, alpha, beta, seen };
}

test("投递：写进接收方历史、来源如实标注、置 dirty，但不跨角色渲染", () => {
  const fixture = createFixture({ replies: ["收到"] });
  const outcome = deliver({ from: fixture.alpha, to: fixture.beta, text: "在吗？", clock: fixture.clock });
  assert.equal(outcome.ok, true);
  const history = fixture.beta.experience.history();
  assert.equal(history.length, 1);
  assert.equal(history[0].role, "user");
  assert.equal(history[0].hop, 1);
  assert.match(history[0].text, /^\[来自 A 的消息\]\n在吗？/);
  assert.equal(fixture.beta.dirty, true);
  assert.equal(existsSync(join(fixture.beta.directory, "experience.md")), false);
  assert.equal(fixture.alpha.experience.history().length, 0);
});

test("唤醒：接收方跑一轮，回复写进自己历史，dirty 复位", async () => {
  const fixture = createFixture({ replies: ["在的，什么事？"] });
  deliver({ from: fixture.alpha, to: fixture.beta, text: "在吗？", clock: fixture.clock });
  await fixture.registry.runnerOf("B").wake({ reason: "测试唤醒" });
  const history = fixture.beta.experience.history();
  assert.equal(history.length, 2);
  assert.equal(history[1].role, "assistant");
  assert.equal(history[1].text, "在的，什么事？");
  assert.equal(fixture.beta.dirty, false);
  const markdown = fixture.beta.experience.persist({ systemPrompt: "你是 B", userMessage: null });
  assert.match(markdown, /\[来自 A 的消息\]/);
});

test("块 3 不重复承载跨角色消息：它只在块 2 原文区出现一次", async () => {
  const fixture = createFixture({ replies: ["收到"] });
  deliver({ from: fixture.alpha, to: fixture.beta, text: "任务开始", clock: fixture.clock });
  await fixture.registry.runnerOf("B").wake({ reason: "测试" });
  const document = fixture.beta.experience.document({ systemPrompt: "你是 B", userMessage: null });
  const occurrences =
    document.recent.filter((message) => message.text.includes("[来自 A 的消息]")).length +
    (document.userMessage === null ? 0 : 1);
  assert.equal(occurrences, 1);
});

test("角色级串行：并发唤醒时同一角色不会同时跑两个 turn", async () => {
  const fixture = createFixture({ replies: [] });
  const clock = createSteppingClock("2026-12-08 10:00:00");
  let active = 0;
  let maxActive = 0;
  const slowResponder = {
    async turn(request: TurnRequest): Promise<void> {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      request.character.experience.appendMessage({ role: "assistant", text: "回执", time: clock.now() });
    },
  };
  const registry = createCharacterRegistry({ responder: slowResponder, clock });
  const beta = createCharacter({
    name: "B",
    directory: join(fixture.root, "B2"),
    systemPrompt: "你是 B",
    policy,
    ipu: createFakeIPU([]),
    clock,
  });
  registry.add(beta);
  deliver({ from: fixture.alpha, to: beta, text: "第一条", clock });
  const firstWake = registry.runnerOf("B").wake({ reason: "第一次" });
  deliver({ from: fixture.alpha, to: beta, text: "第二条", clock });
  const secondWake = registry.runnerOf("B").wake({ reason: "第二次" });
  await Promise.all([firstWake, secondWake]);
  assert.equal(maxActive, 1);
  const history = beta.experience.history();
  assert.equal(history.filter((message) => message.role === "user").length, 2);
});

test("hop 预算：超过上限拒绝投递并返回原因，历史不增长", () => {
  const fixture = createFixture({ replies: [] });
  const outcome = deliver({ from: fixture.alpha, to: fixture.beta, text: "再来一次", hop: MAX_HOP, clock: fixture.clock });
  assert.equal(outcome.ok, false);
  assert.match(outcome.error ?? "", /往返预算耗尽/);
  assert.equal(fixture.beta.experience.history().length, 0);
});

test("跨角色对话工具：返回对方回复，回复来自对方历史", async () => {
  const fixture = createFixture({ replies: ["我是 B，收到你的消息。"] });
  const outcome = await sendToCharacter({
    registry: fixture.registry,
    from: fixture.alpha,
    to: fixture.beta,
    text: "请确认任务",
    clock: fixture.clock,
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.reply, "我是 B，收到你的消息。");
  assert.equal(fixture.beta.experience.history().filter((message) => message.role === "assistant").length, 1);
  assert.equal(fixture.seen.length, 1);
});

test("用户输入也走同一个唤醒入口：带 userText 的唤醒会把话写进自己的历史", async () => {
  const fixture = createFixture({ replies: ["你好，我是 B"] });
  await fixture.registry.runnerOf("B").wake({ reason: "用户输入", userText: "你好" });
  assert.equal(fixture.seen.length, 1);
  assert.equal(fixture.seen[0].userText, "你好");
  const beta = fixture.beta as Character;
  assert.equal(beta.experience.history().filter((message) => message.role === "assistant").length, 1);
});

