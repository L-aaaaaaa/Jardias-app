import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

function createHost() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-memory-"));
  const ipu: IPU = {
    async complete() {
      return "用户与角色讨论了价值本质，并达成两层结构的共识。";
    },
  };
  const host = createCharacterHost({
    rootDirectory: root,
    policy: { ...DEFAULT_POLICY, compressionRatio: 1 },
    ipu,
    clock: createSteppingClock("2026-12-08 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "记忆工具", systemPrompt: "你是记忆工具测试角色。" });
  const experience = host.experienceOf("记忆工具");
  experience.appendMessage({ role: "user", text: "我们来讨论价值的本质", time: "2026-12-08 09:58:00" });
  experience.appendMessage({ role: "assistant", text: "好，先从关系论开始", time: "2026-12-08 09:58:30" });
  experience.appendMessage({ role: "user", text: "那规范性问题怎么解决", time: "2026-12-08 09:59:00" });
  experience.appendMessage({ role: "assistant", text: "引入不可还原的基元：痛苦本身是坏的", time: "2026-12-08 09:59:30" });
  return { host, experience };
}

test("summarize_conversation：返回参考格式的总结结果", async () => {
  const { host } = createHost();
  const outcome = await host.tools.invoke("记忆工具", "summarize_conversation", {
    time_ranges: [["2026-12-08 09:58:00", "2026-12-08 09:59:30"]],
  });
  assert.equal(outcome.ok, true);
  assert.match(outcome.text, /^\[OK\] 已总结 \d+ 条摘要/);
  assert.match(outcome.text, /时间: 2026-12-08 09:58:00 ~ 2026-12-08 09:59:30/);
  assert.match(outcome.text, /ID: L1-\d{8}\d{6}/);
});

test("archive_recent_talk：按话题归档并返回轮次与 T- id", async () => {
  const { host, experience } = createHost();
  const outcome = await host.tools.invoke("记忆工具", "archive_recent_talk", {
    topic_label: "价值本质讨论",
    time_range_start: "2026-12-08 09:58:00",
    time_range_end: "2026-12-08 09:59:30",
  });
  assert.equal(outcome.ok, true);
  assert.match(outcome.text, /^\[OK\] 话题「价值本质讨论」已归档/);
  assert.match(outcome.text, /轮次: 2 轮/);
  assert.match(outcome.text, /ID: T-\d{8}\d{6}/);

  // 话题归档保留原文
  const markdown = experience.persist({ systemPrompt: "你是记忆工具测试角色。", userMessage: null });
  assert.match(markdown, /痛苦本身是坏的/);
});

test("recall_topic：按话题名召回原文，并带上话题 ID", async () => {
  const { host } = createHost();
  await host.tools.invoke("记忆工具", "archive_recent_talk", {
    topic_label: "价值本质讨论",
    time_range_start: "2026-12-08 09:58:00",
    time_range_end: "2026-12-08 09:59:30",
  });
  const recalled = await host.tools.invoke("记忆工具", "recall_topic", { topic_label: "价值本质讨论" });
  assert.equal(recalled.ok, true);
  assert.match(recalled.text, /^\[话题回想\] 找到「价值本质讨论」（ID: T-/);
  assert.match(recalled.text, /将以下内容注入上下文/);
  assert.match(recalled.text, /痛苦本身是坏的/);
});

test("recall_topic：话题不存在时给人话错误", async () => {
  const { host } = createHost();
  const recalled = await host.tools.invoke("记忆工具", "recall_topic", { topic_label: "不存在的话题" });
  assert.equal(recalled.ok, false);
  assert.match(recalled.text, /没有找到话题「不存在的话题」/);
});
