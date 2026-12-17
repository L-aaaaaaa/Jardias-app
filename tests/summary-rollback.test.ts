import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

test("rollback_summary：删掉 L1 后原文回到近期区，台账同步删除", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-rollback-"));
  const ipu: IPU = { async complete() { return "保留约束与结论。"; } };
  const host = createCharacterHost({
    rootDirectory: root,
    policy: { ...DEFAULT_POLICY, compressionRatio: 1 },
    ipu,
    clock: createSteppingClock("2026-12-12 16:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const experience = host.experienceOf("甲");
  experience.appendMessage({ role: "user", text: "关键约束 A。", time: "2026-12-12 15:00:00" });
  experience.appendMessage({ role: "assistant", text: "记录 A。", time: "2026-12-12 15:00:10" });
  const archived = await host.tools.invoke("甲", "summarize_conversation", {
    time_ranges: [["2026-12-12 15:00:00", "2026-12-12 15:00:10"]],
  });
  assert.equal(archived.ok, true, archived.text);
  const summary = experience.summaries()[0];
  assert.ok(summary?.id);

  const rolled = await host.tools.invoke("甲", "rollback_summary", { id: summary.id });
  assert.equal(rolled.ok, true, rolled.text);
  assert.equal(experience.summaries().length, 0);
  const document = experience.document({ systemPrompt: "你是甲。" });
  assert.match(document.recent.map((message) => message.text).join("\n"), /关键约束 A/);
  const logPath = join(root, "甲", "summaries", "compression_log.json");
  const log = existsSync(logPath) ? JSON.parse(readFileSync(logPath, "utf8")) as unknown[] : [];
  assert.equal(log.length, 0);
});

test("rollback_summary：不存在的 id 给人话错误", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-rollback-missing-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu: { async complete() { return "摘要"; } },
    clock: createSteppingClock("2026-12-12 16:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const outcome = await host.tools.invoke("甲", "rollback_summary", { id: "L1-nope" });
  assert.equal(outcome.ok, false);
  assert.match(outcome.text, /没有找到摘要/);
});
