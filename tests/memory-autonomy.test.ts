import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

const SUMMARY = "保留结论与未决项。";

function createHost() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-autonomy-"));
  const ipu: IPU = { async complete() { return SUMMARY; } };
  const host = createCharacterHost({
    rootDirectory: root,
    policy: { ...DEFAULT_POLICY, compressionRatio: 1 },
    topicLevelThreshold: 2,
    ipu,
    clock: createSteppingClock("2026-12-12 13:50:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "记忆验收", systemPrompt: "你是记忆验收角色。" });
  return { root, host };
}

function appendHistory(host: ReturnType<typeof createHost>["host"]): void {
  const experience = host.experienceOf("记忆验收");
  experience.appendMessage({ role: "user", text: "第一条决定：保留 A 约束。", time: "2026-12-12 13:00:00" });
  experience.appendMessage({ role: "assistant", text: "过程 A，已改未验证。", time: "2026-12-12 13:00:10" });
  experience.appendMessage({ role: "user", text: "第二条决定：保留 B 约束。", time: "2026-12-12 13:01:00" });
  experience.appendMessage({ role: "assistant", text: "过程 B，验证通过。", time: "2026-12-12 13:01:10" });
}

test("归档预演不落盘，确认后才生成 L1", async () => {
  const { root, host } = createHost();
  appendHistory(host);
  const preview = await host.tools.invoke("记忆验收", "summarize_conversation", {
    time_ranges: [["2026-12-12 13:00:00", "2026-12-12 13:01:10"]],
    preview: true,
    detail: "brief",
  });
  assert.equal(preview.ok, true, preview.text);
  assert.match(preview.text, /预览/);
  assert.equal(host.experienceOf("记忆验收").summaries().length, 0);
  assert.equal(existsSync(join(root, "记忆验收", "summaries", "L1")), false);

  const confirmed = await host.tools.invoke("记忆验收", "summarize_conversation", {
    time_ranges: [["2026-12-12 13:00:00", "2026-12-12 13:01:10"]],
  });
  assert.equal(confirmed.ok, true, confirmed.text);
  assert.match(confirmed.text, /已总结 1 条/);
  assert.equal(readdirSync(join(root, "记忆验收", "summaries", "L1")).length, 1);
});

test("keep_time_ranges：只归档未保留的消息，保留原文仍在近期区", async () => {
  const { host } = createHost();
  appendHistory(host);
  const outcome = await host.tools.invoke("记忆验收", "summarize_conversation", {
    time_ranges: [["2026-12-12 13:00:00", "2026-12-12 13:01:10"]],
    keep_time_ranges: [["2026-12-12 13:00:00", "2026-12-12 13:00:10"]],
  });
  assert.equal(outcome.ok, true, outcome.text);

  const summaries = host.experienceOf("记忆验收").summaries();
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].sourceTime.some(([start]) => start === "2026-12-12 13:00:00"), false);
  const document = host.experienceOf("记忆验收").document({ systemPrompt: "你是记忆验收角色。" });
  const recent = document.recent.map((message) => message.text).join("\n");
  assert.match(recent, /第一条决定/);
  assert.match(recent, /过程 A/);
  assert.doesNotMatch(recent, /第二条决定/);
  assert.doesNotMatch(recent, /过程 B/);
});

test("upgrade_topic：canonical 话题只有一条 L1，topic L2 暂缓", async () => {
  const { host } = createHost();
  appendHistory(host);
  for (const [start, end] of [
    ["2026-12-12 13:00:00", "2026-12-12 13:00:10"],
    ["2026-12-12 13:01:00", "2026-12-12 13:01:10"],
  ]) {
    const archived = await host.tools.invoke("记忆验收", "archive_recent_talk", {
      topic_label: "验收话题",
      time_range_start: start,
      time_range_end: end,
    });
    assert.equal(archived.ok, true, archived.text);
  }
  const upgraded = await host.tools.invoke("记忆验收", "upgrade_topic", { topic_label: "验收话题" });
  assert.equal(upgraded.ok, true, upgraded.text);
  const topic = host.experienceOf("记忆验收").topicSummaries().filter((entry) => entry.topicLabel === "验收话题");
  assert.equal(topic.filter((entry) => entry.level === 1).length, 1);
  assert.equal(topic.some((entry) => entry.level === 2), false);
  const canonical = topic.find((entry) => entry.level === 1);
  assert.equal(canonical?.evidence?.length, 2);
});
