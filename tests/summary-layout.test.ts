import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

const SUMMARY = "用户与角色讨论了价值本质，达成两层结构共识。";

function createHost() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-log-"));
  const ipu: IPU = { async complete() { return SUMMARY; } };
  const host = createCharacterHost({
    rootDirectory: root,
    policy: { ...DEFAULT_POLICY, compressionRatio: 1 },
    ipu,
    clock: createSteppingClock("2026-12-08 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "布局测试", systemPrompt: "你是布局测试角色。" });
  const experience = host.experienceOf("布局测试");
  experience.appendMessage({ role: "user", text: "讨论价值本质", time: "2026-12-08 09:58:00" });
  experience.appendMessage({ role: "assistant", text: "好", time: "2026-12-08 09:58:30" });
  experience.appendMessage({ role: "user", text: "规范性怎么来", time: "2026-12-08 09:59:00" });
  experience.appendMessage({ role: "assistant", text: "痛苦本身是坏的", time: "2026-12-08 09:59:30" });
  return { root, host };
}

test("布局：摘要一条一文件，写在 summaries/L1 下", async () => {
  const { root, host } = createHost();
  await host.tools.invoke("布局测试", "summarize_conversation", {
    time_ranges: [["2026-12-08 09:58:00", "2026-12-08 09:59:30"]],
  });
  const levelDirectory = join(root, "布局测试", "summaries", "L1");
  assert.equal(existsSync(levelDirectory), true);
  const files = readdirSync(levelDirectory);
  assert.equal(files.length, 1);
  assert.match(files[0], /^L1-\d{8}\d{6}\.json$/);

  const stored = JSON.parse(readFileSync(join(levelDirectory, files[0]), "utf8"));
  assert.equal(typeof stored.summary, "string");
  assert.equal(stored.id.startsWith("L1-"), true);
});

test("台账：时间线归档写 compression_log，带 l1_id 与消息下标", async () => {
  const { root, host } = createHost();
  const outcome = await host.tools.invoke("布局测试", "summarize_conversation", {
    time_ranges: [["2026-12-08 09:58:00", "2026-12-08 09:59:30"]],
  });
  assert.equal(outcome.ok, true);

  const logPath = join(root, "布局测试", "summaries", "compression_log.json");
  assert.equal(existsSync(logPath), true);
  const log = JSON.parse(readFileSync(logPath, "utf8")) as Array<Record<string, unknown>>;
  assert.equal(log.length, 1);
  assert.match(String(log[0].id), /^C-/);
  assert.equal(log[0].source, "summarize_conversation");
  assert.match(String(log[0].l1_id), /^L1-/);
  assert.equal(log[0].abs_from, 0);
  assert.equal(log[0].abs_to, 3);
  assert.match(String(log[0].compressed_at), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
});

test("布局：话题摘要也是 L1 下的一条一文件，带 topic_label", async () => {
  const { root, host } = createHost();
  await host.tools.invoke("布局测试", "archive_recent_talk", {
    topic_label: "价值本质讨论",
    time_range_start: "2026-12-08 09:58:00",
    time_range_end: "2026-12-08 09:59:30",
  });
  const levelDirectory = join(root, "布局测试", "summaries", "L1");
  const files = readdirSync(levelDirectory);
  assert.equal(files.length, 1);
  assert.match(files[0], /^T-\d{8}\d{6}\.json$/);
  const stored = JSON.parse(readFileSync(join(levelDirectory, files[0]), "utf8"));
  assert.equal(stored.topic_label, "价值本质讨论");
});
