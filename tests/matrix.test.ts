import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import type { PyramidPolicy } from "../src/data-shape/config.ts";
import { createExperienceStore } from "../src/experience/experience-store.ts";
import { createHistoryStore } from "../src/experience/history-store.ts";
import { createLayerStore } from "../src/experience/layer-store.ts";
import { createPyramid } from "../src/experience/pyramid.ts";
import { renderExperience } from "../src/experience/render-experience.ts";
import { createRoundController } from "../src/experience/round-controller.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";

const POLICY: PyramidPolicy = {
  triggerRounds: 2,
  levelThreshold: 2,
  compressionRatio: 0.33,
  maxLevel: 3,
};

const ASSISTANT_TEXT = "连接正常，可以继续下一步。";

/** 6 轮推演夹具：假 ipu 依次返回 L1-1、L1-2、L2-1、L1-3。 */
function createFixture() {
  const directory = mkdtempSync(join(tmpdir(), "jardias3-matrix-"));
  const historyStore = createHistoryStore(join(directory, "history.json"));
  const layerStore = createLayerStore({ directory: join(directory, "summaries"), pyramid: "history" });
  const clock = createSteppingClock("2026-07-29 22:43:55");
  const ipu = createFakeIPU(["两轮测试全部正常。", "两轮测试全部正常。", "四轮均正常", "两轮测试全部正常。"]);
  const pyramid = createPyramid({ layerStore, ipu, policy: POLICY, clock });
  const controller = createRoundController({ historyStore, pyramid, policy: POLICY, clock });
  const experienceStore = createExperienceStore(join(directory, "experience.md"));
  return { controller, layerStore, experienceStore, ipu };
}

test("逐轮期望矩阵 0–6 轮：L1/L2 条数、注入摘要、原文区逐格对上", async () => {
  const fixture = createFixture();
  const { controller, layerStore } = fixture;

  assert.equal(layerStore.read(1).length, 0);
  assert.equal(layerStore.read(2).length, 0);

  const expected: Array<{
    round: number;
    level1: number;
    level2: number;
    injectedLevels: number[];
    recentCount: number;
  }> = [
    { round: 1, level1: 0, level2: 0, injectedLevels: [], recentCount: 2 },
    { round: 2, level1: 1, level2: 0, injectedLevels: [1], recentCount: 0 },
    { round: 3, level1: 1, level2: 0, injectedLevels: [1], recentCount: 2 },
    { round: 4, level1: 2, level2: 1, injectedLevels: [2], recentCount: 0 },
    { round: 5, level1: 2, level2: 1, injectedLevels: [2], recentCount: 2 },
    { round: 6, level1: 3, level2: 1, injectedLevels: [2, 1], recentCount: 0 },
  ];

  for (const row of expected) {
    await controller.runRound({ userText: `测试对话 ${row.round}`, assistantText: ASSISTANT_TEXT });
    assert.equal(layerStore.read(1).length, row.level1, `第 ${row.round} 轮 L1 条数`);
    assert.equal(layerStore.read(2).length, row.level2, `第 ${row.round} 轮 L2 条数`);
    const document = controller.buildDocument({ systemPrompt: "你是测试员", userMessage: null });
    assert.deepEqual(
      document.timeline.map((entry) => entry.level),
      row.injectedLevels,
      `第 ${row.round} 轮注入的摘要层级`,
    );
    assert.equal(document.recent.length, row.recentCount, `第 ${row.round} 轮原文区条数`);
  }
});

test("L2 的 source_time 是两条 L1 区间的扁平拼接，不是整体跨度", async () => {
  const fixture = createFixture();
  const { controller, layerStore } = fixture;
  for (let round = 1; round <= 4; round += 1) {
    await controller.runRound({ userText: `测试对话 ${round}`, assistantText: ASSISTANT_TEXT });
  }
  const level1 = layerStore.read(1);
  const level2 = layerStore.read(2);
  assert.equal(level2.length, 1);
  assert.deepEqual(level2[0].sourceTime, [...level1[0].sourceTime, ...level1[1].sourceTime]);
  assert.equal(level2[0].sourceTime.length, 2);
});

test("第 4 轮升级前后：L1 全部保留在层文件，只是不再注入", async () => {
  const fixture = createFixture();
  const { controller, layerStore } = fixture;
  for (let round = 1; round <= 4; round += 1) {
    await controller.runRound({ userText: `测试对话 ${round}`, assistantText: ASSISTANT_TEXT });
  }
  assert.equal(layerStore.read(1).length, 2);
  const document = controller.buildDocument({ systemPrompt: "身份", userMessage: null });
  assert.deepEqual(
    document.timeline.map((entry) => entry.summary),
    ["四轮均正常"],
  );
});

test("块 2 渲染出的摘要区同时含 L2 与未被覆盖的 L1", async () => {
  const fixture = createFixture();
  const { controller, experienceStore } = fixture;
  for (let round = 1; round <= 6; round += 1) {
    await controller.runRound({ userText: `测试对话 ${round}`, assistantText: ASSISTANT_TEXT });
  }
  const document = controller.buildDocument({ systemPrompt: "身份", userMessage: "继续" });
  const markdown = renderExperience(document);
  experienceStore.write(markdown);
  assert.match(markdown, /"level": 2/);
  assert.match(markdown, /"level": 1/);
  assert.match(markdown, /四轮均正常/);
  assert.match(markdown, /两轮测试全部正常/);
});

test("摘要未压缩时直接报错，不静默接受", async () => {
  const directory = mkdtempSync(join(tmpdir(), "jardias3-ratio-"));
  const layerStore = createLayerStore({ directory: join(directory, "summaries"), pyramid: "history" });
  const ipu = createFakeIPU([
    "这是一段完全没有压缩的复述，长度明显超过原文的三分之一，应当被拒绝。",
    "这是一段完全没有压缩的复述，长度明显超过原文的三分之一，应当被拒绝。",
  ]);
  const pyramid = createPyramid({ layerStore, ipu, policy: POLICY, clock: createSteppingClock("2026-07-29 22:43:55") });
  await assert.rejects(
    pyramid.archive({ sourceText: "测试对话 1\n连接正常", sourceTime: [["2026-07-29 22:43:55", "2026-07-29 22:43:56"]] }),
    /摘要未压缩/,
  );
  assert.equal(layerStore.read(1).length, 0);
});

test("未满额不升级：第 6 轮 L1 有 3 条但只有一个完整窗口", async () => {
  const fixture = createFixture();
  const { controller, layerStore } = fixture;
  for (let round = 1; round <= 6; round += 1) {
    await controller.runRound({ userText: `测试对话 ${round}`, assistantText: ASSISTANT_TEXT });
  }
  assert.equal(layerStore.read(1).length, 3);
  assert.equal(layerStore.read(2).length, 1);
});
