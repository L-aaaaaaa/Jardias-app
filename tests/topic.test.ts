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
import { createTopicService } from "../src/experience/topic.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";

const policy: PyramidPolicy = { triggerRounds: 100, levelThreshold: 2, compressionRatio: 0.33, maxLevel: 3 };

function createFixture(responses: string[]) {
  const directory = mkdtempSync(join(tmpdir(), "jardias3-topic-"));
  const historyStore = createHistoryStore(join(directory, "history.json"));
  const clock = createSteppingClock("2026-07-12 10:00:00");
  const ipu = createFakeIPU(responses);
  const summariesDirectory = join(directory, "summaries");
  const layerStore = createLayerStore({ directory: summariesDirectory, pyramid: "history" });
  const pyramid = createPyramid({ layerStore, ipu, policy, clock });
  const topicService = createTopicService({
    directory: summariesDirectory,
    ipu,
    clock,
    compressionRatio: 0.33,
    levelThreshold: 2,
    maxLevel: 3,
  });
  const controller = createRoundController({ historyStore, pyramid, policy, clock, topicService });
  const experienceStore = createExperienceStore(join(directory, "experience.md"));
  return { directory, historyStore, topicService, controller, experienceStore };
}

function seedHistory(store: ReturnType<typeof createFixture>["historyStore"]): void {
  const rows: Array<["user" | "assistant", string, string]> = [
    ["user", "早上跑了五公里，配速六分钟，心率一百四十五，感觉不错", "2026-07-12 10:01:00"],
    ["assistant", "不错，注意补水和拉伸，明天可以休息一天", "2026-07-12 10:01:30"],
    ["user", "午后游了八百米蛙泳，比上周快了两分钟", "2026-07-12 10:03:00"],
    ["assistant", "蛙泳很稳，划水节奏比上次整齐", "2026-07-12 10:03:30"],
  ];
  for (const [role, text, time] of rows) store.append({ role, text, time });
}

test("话题归档：写话题摘要 section，原文区一条不少", async () => {
  const fixture = createFixture(["运动话题：两次训练，状态良好。"]);
  seedHistory(fixture.historyStore);
  const outcome = await fixture.controller.archiveTopic({
    label: "运动话题",
    timeRanges: [["2026-07-12 10:01:00", "2026-07-12 10:03:30"]],
  });
  assert.equal(outcome.ok, true);
  const document = fixture.controller.buildDocument({ systemPrompt: "身份", userMessage: null });
  assert.equal(document.topics.length, 1);
  assert.equal(document.topics[0].pyramid, "topic");
  assert.equal(document.topics[0].summary, "运动话题：两次训练，状态良好。");
  // 话题金字塔不删原文
  assert.equal(document.recent.length, 4);
  // 也不进时间线摘要
  assert.equal(document.timeline.length, 0);
  // 话题摘要带消息编号：块 2 的 msg_indices / range_msg_indices 要用
  assert.deepEqual(document.topics[0].msgIndices, [0, 3]);
  assert.equal(document.topics[0].messageCount, 4);
});

test("话题归档落在 话题摘要/标签/L1.json，标签可枚举", async () => {
  const fixture = createFixture(["运动话题：两次训练，状态良好。"]);
  seedHistory(fixture.historyStore);
  await fixture.controller.archiveTopic({
    label: "运动 话题",
    timeRanges: [["2026-07-12 10:01:00", "2026-07-12 10:01:30"]],
  });
  assert.deepEqual(fixture.topicService.labels(), ["运动_话题"]);
  const store = createLayerStore({ directory: join(fixture.directory, "summaries"), pyramid: "topic", topicLabel: "运动_话题" });
  assert.equal(store.read(1).length, 1);
  assert.equal(store.read(1)[0].pyramid, "topic");
});

test("非法标签与空区间都返回明确错误", async () => {
  const fixture = createFixture([]);
  seedHistory(fixture.historyStore);
  const badLabel = await fixture.controller.archiveTopic({
    label: "a/b",
    timeRanges: [["2026-07-12 10:01:00", "2026-07-12 10:01:30"]],
  });
  assert.equal(badLabel.ok, false);
  assert.match(badLabel.ok === false ? badLabel.error : "", /不能包含这些字符/);
  const noHit = await fixture.controller.archiveTopic({
    label: "运动话题",
    timeRanges: [["2099-01-01 00:00:00", "2099-01-01 00:00:01"]],
  });
  assert.equal(noHit.ok, false);
  assert.match(noHit.ok === false ? noHit.error : "", /source_time/);
});

test("多个话题共存，块 2 话题区按时间升序呈现", async () => {
  const fixture = createFixture(["工作话题索引。", "运动话题索引。"]);
  seedHistory(fixture.historyStore);
  await fixture.controller.archiveTopic({
    label: "工作话题",
    timeRanges: [["2026-07-12 10:03:00", "2026-07-12 10:03:30"]],
  });
  await fixture.controller.archiveTopic({
    label: "运动话题",
    timeRanges: [["2026-07-12 10:01:00", "2026-07-12 10:01:30"]],
  });
  const document = fixture.controller.buildDocument({ systemPrompt: "身份", userMessage: null });
  assert.deepEqual(
    document.topics.map((entry) => entry.summary),
    ["运动话题索引。", "工作话题索引。"],
  );
  const markdown = renderExperience(document);
  fixture.experienceStore.write(markdown);
  assert.match(markdown, /运动话题索引[\s\S]*## 近期对话原文/);
  assert.ok(markdown.indexOf("运动话题索引") < markdown.indexOf("工作话题索引"), "话题应按来源时间升序");
});

test("话题显式升级：canonical 后 L1 恒为 1 条，upgrade 返回空", async () => {
  // canonical 语义落地后，同一话题标签只维护一条 L1（第二次归档会并进同一条，
  // 并多调用一次 IPU 重提炼总述），levelThreshold 永远满足不了。
  // 话题 L2 暂缓，等 canonical 版本化（旧版本归档成只读 L1）后再做；
  // 时间线金字塔的 L2 不受影响，仍有 tests/experience-flow.test.ts 等覆盖。
  const fixture = createFixture([
    "运动话题索引一。",
    "运动话题索引二。",
    "两次归档合并后的总述。",
  ]);
  seedHistory(fixture.historyStore);
  await fixture.controller.archiveTopic({
    label: "运动话题",
    timeRanges: [["2026-07-12 10:01:00", "2026-07-12 10:01:30"]],
  });
  const notYet = await fixture.topicService.upgrade("运动话题");
  assert.deepEqual(notYet, { ok: true, entries: [] });

  await fixture.controller.archiveTopic({
    label: "运动话题",
    timeRanges: [["2026-07-12 10:03:00", "2026-07-12 10:03:30"]],
  });
  const store = createLayerStore({
    directory: join(fixture.directory, "summaries"),
    pyramid: "topic",
    topicLabel: "运动话题",
  });
  assert.equal(store.read(1).length, 1, "canonical：同一标签只有一条 L1");

  const upgraded = await fixture.topicService.upgrade("运动话题");
  assert.deepEqual(upgraded, { ok: true, entries: [] }, "话题 L2 暂缓，upgrade 返回空");
  assert.equal(store.read(2).length, 0, "不生成 L2");
});





