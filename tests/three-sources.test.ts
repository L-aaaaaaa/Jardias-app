import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import type { PyramidPolicy } from "../src/data-shape/config.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";
import { createCharacter } from "../src/multi-character/character.ts";
import { createCharacterRegistry } from "../src/multi-character/character-registry.ts";
import type { TurnRequest } from "../src/multi-character/character-runner.ts";
import { deliver } from "../src/multi-character/delivery.ts";
import { formatScheduleTrigger } from "../src/shice/trigger.ts";
import { createScheduler } from "../src/shice/scheduler.ts";

const policy: PyramidPolicy = { triggerRounds: 100, levelThreshold: 2, compressionRatio: 0.33, maxLevel: 3 };

test("三源归一：用户输入、跨角色消息、时策触发都进同一个唤醒入口", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-sources-"));
  const clock = createSteppingClock("2026-12-08 09:00:00");
  const seen: TurnRequest[] = [];
  const responder = {
    async turn(request: TurnRequest): Promise<void> {
      seen.push(request);
      request.character.experience.appendMessage({ role: "assistant", text: `回复：${request.reason}`, time: clock.now() });
    },
  };
  const registry = createCharacterRegistry({ responder, clock });
  const alpha = createCharacter({ name: "A", directory: join(root, "A"), systemPrompt: "你是 A", policy, ipu: createFakeIPU([]), clock });
  const beta = createCharacter({ name: "B", directory: join(root, "B"), systemPrompt: "你是 B", policy, ipu: createFakeIPU([]), clock });
  registry.add(alpha);
  registry.add(beta);

  const scheduler = createScheduler({
    filePath: join(root, "schedule.json"),
    clock,
    onFire: async (event) => {
      beta.experience.appendMessage({ role: "user", text: formatScheduleTrigger(event), time: clock.now() });
      beta.dirty = true;
      await registry.runnerOf("B").wake({ reason: "时策触发" });
    },
  });

  // 源 1：用户输入（带 userText，进块 3）
  await registry.runnerOf("B").wake({ reason: "用户输入", userText: "你好" });

  // 源 2：跨角色消息（先落历史，再唤醒）
  deliver({ from: alpha, to: beta, text: "请开始", clock });
  await registry.runnerOf("B").wake({ reason: "消息来自 A" });

  // 源 3：时策触发（注入一条 user 消息，再唤醒）
  scheduler.add({ characterName: "B", label: "提醒喝水", timestamps: ["2026-12-08 09:00:01"] });
  await scheduler.tick("2026-12-08 09:00:02");

  assert.equal(seen.length, 3);
  assert.deepEqual(
    seen.map((request) => request.userText),
    ["你好", undefined, undefined],
  );
  assert.deepEqual(
    seen.map((request) => request.character.name),
    ["B", "B", "B"],
  );

  const history = beta.experience.history();
  assert.equal(history.filter((message) => message.role === "assistant").length, 3);
  const scheduled = history.find((message) => message.text.includes("【时策任务触发"));
  assert.ok(scheduled, "时策触发应落进历史");
  assert.match(scheduled?.text ?? "", /本次行动：提醒喝水/);
  assert.match(scheduled?.text ?? "", /本次为第 1 项 时策任务，共1项，没有错过的任务，剩余 0项/);
});

test("三源归一：没有新输入时唤醒是空转，不会白跑一轮", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-sources-"));
  const clock = createSteppingClock("2026-12-08 09:00:00");
  let turns = 0;
  const registry = createCharacterRegistry({
    responder: {
      async turn(): Promise<void> {
        turns += 1;
      },
    },
    clock,
  });
  const beta = createCharacter({ name: "B", directory: join(root, "B"), systemPrompt: "你是 B", policy, ipu: createFakeIPU([]), clock });
  registry.add(beta);
  await registry.runnerOf("B").wake({ reason: "空唤醒" });
  assert.equal(turns, 0);
  assert.equal(registry.runnerOf("B").pending(), 0);
});




