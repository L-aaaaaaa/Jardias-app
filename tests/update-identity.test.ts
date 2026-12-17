import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tempCharacterDirectory } from "./support/temp-character.ts";
import { createSteppingClock } from "../src/common/clock.ts";
import type { PyramidPolicy } from "../src/data-shape/config.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";
import { createExperienceService } from "../src/plugins/experience-plugin.ts";
import { createExperienceTools } from "../src/tool/experience-tools.ts";
import { createToolRegistry } from "../src/tool/registry.ts";
import type { ToolContext } from "../src/tool/registry.ts";

const policy: PyramidPolicy = { triggerRounds: 100, levelThreshold: 2, compressionRatio: 0.33, maxLevel: 3 };

test("自我手术：update_identity 改写块 0，并且下一轮真的用新身份", async () => {
  const directory = tempCharacterDirectory("jardias3-identity-");
  const ipu = createFakeIPU(["好的"]);
  const service = createExperienceService({
    characterDirectory: directory,
    policy,
    ipu,
    clock: createSteppingClock("2026-12-08 09:00:00"),
    systemPrompt: "你是旧身份。",
  });
  const registry = createToolRegistry(createExperienceTools());
  const context: ToolContext = { characterName: "测试", experience: service };

  const outcome = await registry.invoke("update_identity", context, { system_prompt: "你是新身份，说话像老师。" });
  assert.equal(outcome.ok, true);
  assert.match(outcome.text, /下一轮起生效/);

  const markdown = readFileSync(join(directory, "experience.md"), "utf8");
  assert.match(markdown, /你是新身份，说话像老师。/);
  assert.doesNotMatch(markdown, /你是旧身份。/);

  await service.runTurn({ userText: "你好", systemPrompt: "你是新身份，说话像老师。" });
  const sent = ipu.calls[0].messages ?? [];
  assert.ok(
    sent.some((message) => message.role === "system" && message.content.includes("你是新身份")),
    "这一轮发给模型的系统消息应该是新身份",
  );
});

test("自我手术：空身份被拒绝，块 0 不变", async () => {
  const directory = tempCharacterDirectory("jardias3-identity-");
  const service = createExperienceService({
    characterDirectory: directory,
    policy,
    ipu: createFakeIPU([]),
    clock: createSteppingClock("2026-12-08 09:00:00"),
    systemPrompt: "你是旧身份。",
  });
  const registry = createToolRegistry(createExperienceTools());
  const context: ToolContext = { characterName: "测试", experience: service };
  service.persist({ systemPrompt: "你是旧身份。", userMessage: null });
  const outcome = await registry.invoke("update_identity", context, { system_prompt: "   " });
  assert.equal(outcome.ok, false);
  const markdown = readFileSync(join(directory, "experience.md"), "utf8");
  assert.match(markdown, /你是旧身份。/);
});


test("自我手术：回合内改身份后，回合结束时不会被旧提示词覆盖", async () => {
  const directory = tempCharacterDirectory("jardias3-identity-");
  const service = createExperienceService({
    characterDirectory: directory,
    policy,
    ipu: createFakeIPU([]),
    clock: createSteppingClock("2026-12-08 09:00:00"),
    systemPrompt: "你是旧身份。",
  });
  service.persist({ systemPrompt: "你是旧身份。", userMessage: null });

  await service.runTurn({
    userText: "把你自己的身份改成新身份",
    systemPrompt: "你是旧身份。",
    generate: async () => {
      service.updateIdentity("你是新身份。");
      return "改好了。";
    },
  });

  const markdown = readFileSync(join(directory, "experience.md"), "utf8");
  assert.match(markdown, /你是新身份。/);
  assert.doesNotMatch(markdown, /你是旧身份。/);
});
