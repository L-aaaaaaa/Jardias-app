import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tempCharacterDirectory } from "./support/temp-character.ts";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";
import { createExperienceService } from "../src/plugins/experience-plugin.ts";

const SOURCE = "用户偏好记录：喜欢安静、不喜欢吵、周末想休息。".repeat(12);
const SUMMARY = "用户偏好：喜欢安静，不喜欢吵，周末想休息。".repeat(4);

function createService() {
  const directory = tempCharacterDirectory("jardias3-multitopic-");
  const service = createExperienceService({
    characterDirectory: directory,
    policy: { ...DEFAULT_POLICY, compressionRatio: 0.5 },
    ipu: createFakeIPU([SUMMARY, SUMMARY, SUMMARY, SUMMARY, SUMMARY, SUMMARY, SUMMARY, SUMMARY, SUMMARY, SUMMARY]),
    clock: createSteppingClock("2026-12-12 10:00:00"),
    systemPrompt: "你是测试员。",
  });
  return { directory, service };
}

const range = (at: string): [string, string] => [at, at];

test("C3 多话题：同一偏好跨三次仍是一条 canonical，其他话题互不串", async () => {
  const { service } = createService();
  service.appendMessage({ role: "user", text: SOURCE, time: "2026-12-12 10:00:00" });
  service.appendMessage({ role: "user", text: SOURCE, time: "2026-12-12 10:10:00" });
  service.appendMessage({ role: "user", text: SOURCE, time: "2026-12-12 10:20:00" });
  service.appendMessage({ role: "user", text: "工作话题：项目周五截止。".repeat(12), time: "2026-12-12 10:30:00" });
  service.appendMessage({ role: "user", text: "生活话题：周末去公园。".repeat(12), time: "2026-12-12 10:40:00" });

  const first = await service.archiveTopic({ label: "用户偏好", timeRanges: [range("2026-12-12 10:00:00")] });
  const second = await service.archiveTopic({ label: "用户偏好", timeRanges: [range("2026-12-12 10:10:00")] });
  const third = await service.archiveTopic({ label: "用户偏好", timeRanges: [range("2026-12-12 10:20:00")] });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true, second.ok ? "" : second.error);
  assert.equal(third.ok, true, third.ok ? "" : third.error);

  const preferenceTopics = service.topicSummaries().filter((entry) => entry.topicLabel === "用户偏好");
  assert.equal(preferenceTopics.length, 1, "同一话题只保留一条 canonical");
  assert.equal(preferenceTopics[0].evidence?.length, 3, "每次提及一条 evidence");
  assert.equal(preferenceTopics[0].sourceTime.length, 3, "三次时间区间都保留");
  assert.equal(third.ok ? third.entries[0].id : undefined, first.ok ? first.entries[0].id : undefined);

  const work = await service.archiveTopic({ label: "工作", timeRanges: [range("2026-12-12 10:30:00")] });
  const life = await service.archiveTopic({ label: "生活", timeRanges: [range("2026-12-12 10:40:00")] });
  assert.equal(work.ok, true);
  assert.equal(life.ok, true);
  assert.equal(service.topicSummaries().length, 3, "三个标签各一条");
  assert.notEqual(
    work.ok ? work.entries[0].id : undefined,
    life.ok ? life.entries[0].id : undefined,
    "不同标签 id 不撞",
  );
});

test("C3 多话题：topic summaries 不进时间线覆盖，原文仍可保留", async () => {
  const { service } = createService();
  service.appendMessage({ role: "user", text: SOURCE, time: "2026-12-12 11:00:00" });
  const archived = await service.archiveTopic({ label: "用户偏好", timeRanges: [range("2026-12-12 11:00:00")] });
  assert.equal(archived.ok, true);
  const document = service.document({ systemPrompt: "你是测试员。" });
  assert.equal(document.timeline.length, 0);
  assert.equal(document.recent.some((message) => message.text.includes("喜欢安静")), true);
});
