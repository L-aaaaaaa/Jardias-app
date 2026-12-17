import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApplication } from "../src/app.ts";
import { createSteppingClock } from "../src/common/clock.ts";
import type { PyramidPolicy } from "../src/data-shape/config.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";

const policy: PyramidPolicy = { triggerRounds: 2, levelThreshold: 2, compressionRatio: 0.33, maxLevel: 3 };

test("装配：ipu 插件先于 experience 插件装载，服务可用，停止后释放", async () => {
  const characterDirectory = mkdtempSync(join(tmpdir(), "jardias3-app-"));
  const application = await createApplication({
    characterDirectory,
    policy,
    ipu: createFakeIPU(["两轮测试全部正常。"]),
    clock: createSteppingClock("2026-07-29 22:43:55"),
  });
  await application.experience.runRound({ userText: "测试对话 1", assistantText: "连接正常，可以继续下一步。" });
  const outcome = await application.experience.runRound({ userText: "测试对话 2", assistantText: "连接正常，可以继续下一步。" });
  assert.equal(outcome.archived.length, 1);
  assert.equal(application.experience.summaries().length, 1);

  const markdown = application.experience.persist({ systemPrompt: "身份", userMessage: "继续" });
  assert.equal(readFileSync(join(characterDirectory, "experience.md"), "utf8"), markdown);
  assert.equal(application.experience.messages({ systemPrompt: "身份", userMessage: "继续" }).length, 5);
  assert.equal(existsSync(join(characterDirectory, "summaries", "L1")), true);

  await application.stop();
});

test("装配：experience 插件缺少必填配置时直接报错", async () => {
  const characterDirectory = mkdtempSync(join(tmpdir(), "jardias3-app-"));
  const { createExperiencePlugin } = await import("../src/plugins/experience-plugin.ts");
  const { startKernel } = await import("../src/kernel/plugin.ts");
  const { createIPUPlugin } = await import("../src/plugins/ipu-plugin.ts");
  const brokenPlugin = { ...createExperiencePlugin({ characterDirectory, policy }), config: { characterDirectory } };
  await assert.rejects(
    startKernel([createIPUPlugin(createFakeIPU([])), brokenPlugin]),
    /缺少必填字段/,
  );
});


