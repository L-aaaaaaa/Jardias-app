import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

test("系统级单轮预算：同一轮第二次归档被拒绝，新一轮恢复", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-action-limit-"));
  const ipu: IPU = { async complete() { return "保留约束与结论。"; } };
  const host = createCharacterHost({
    rootDirectory: root,
    policy: { ...DEFAULT_POLICY, compressionRatio: 1 },
    ipu,
    clock: createSteppingClock("2026-12-12 16:30:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const experience = host.experienceOf("甲");
  experience.appendMessage({ role: "user", text: "第一段。", time: "2026-12-12 15:00:00" });
  experience.appendMessage({ role: "assistant", text: "收到。", time: "2026-12-12 15:00:10" });
  experience.appendMessage({ role: "user", text: "第二段。", time: "2026-12-12 15:01:00" });
  experience.appendMessage({ role: "assistant", text: "收到。", time: "2026-12-12 15:01:10" });

  experience.beginTurn("turn-1");
  const first = await host.tools.invoke("甲", "summarize_conversation", {
    time_ranges: [["2026-12-12 15:00:00", "2026-12-12 15:00:10"]],
  });
  assert.equal(first.ok, true, first.text);
  const second = await host.tools.invoke("甲", "summarize_conversation", {
    time_ranges: [["2026-12-12 15:01:00", "2026-12-12 15:01:10"]],
  });
  assert.equal(second.ok, false);
  assert.match(second.text, /同一轮|每轮一次|系统限制/);

  experience.beginTurn("turn-2");
  const third = await host.tools.invoke("甲", "summarize_conversation", {
    time_ranges: [["2026-12-12 15:01:00", "2026-12-12 15:01:10"]],
  });
  assert.equal(third.ok, true, third.text);
});

test("preview 不消耗单轮预算", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-action-preview-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu: { async complete() { return "摘要"; } },
    clock: createSteppingClock("2026-12-12 16:30:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const experience = host.experienceOf("甲");
  experience.appendMessage({ role: "user", text: "预览段。", time: "2026-12-12 15:00:00" });
  experience.appendMessage({ role: "assistant", text: "收到。", time: "2026-12-12 15:00:10" });
  experience.beginTurn("turn-1");
  const preview = await host.tools.invoke("甲", "summarize_conversation", {
    time_ranges: [["2026-12-12 15:00:00", "2026-12-12 15:00:10"]],
    preview: true,
  });
  assert.equal(preview.ok, true, preview.text);
  const actual = await host.tools.invoke("甲", "summarize_conversation", {
    time_ranges: [["2026-12-12 15:00:00", "2026-12-12 15:00:10"]],
  });
  assert.equal(actual.ok, true, actual.text);
});
