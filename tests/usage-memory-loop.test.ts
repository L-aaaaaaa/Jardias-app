import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { appendCallEvent } from "../src/experience/call-store.ts";
import type { CallEvent } from "../src/experience/call-store.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

function call(index: number, at: string, input: number, cached: number, output: number, cost: number): CallEvent {
  return {
    id: `call-${index}`,
    character: "甲",
    turnId: `turn-${index}`,
    at,
    kind: "chat",
    inputTokens: input,
    cachedInputTokens: cached,
    outputTokens: output,
    reasoningTokens: 0,
    inputIcp: 0,
    cachedInputIcp: 0,
    reasoningIcp: 0,
    answerIcp: 0,
    totalIcp: 0,
    costUsd: cost,
    latencyMs: 1,
    round: 1,
  };
}

test("L1 闭环：用量区间 → preview → 归档 → recall", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-usage-loop-"));
  const ipu: IPU = { async complete() { return "保留 A 约束与结论。"; } };
  const host = createCharacterHost({
    rootDirectory: root,
    policy: { ...DEFAULT_POLICY, compressionRatio: 1 },
    ipu,
    clock: createSteppingClock("2026-12-12 13:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const experience = host.experienceOf("甲");
  experience.appendMessage({ role: "user", text: "必须保留 A 约束。", time: "2026-12-12 13:00:00" });
  experience.appendMessage({ role: "assistant", text: "收到 A 约束。", time: "2026-12-12 13:00:10" });
  experience.appendMessage({ role: "user", text: "过程性工具输出，可压缩。", time: "2026-12-12 13:01:00" });
  experience.appendMessage({ role: "assistant", text: "过程结束。", time: "2026-12-12 13:01:10" });
  appendCallEvent(join(root, "甲"), call(1, "2026-12-12 13:00:00", 1000, 800, 100, 0.01));
  appendCallEvent(join(root, "甲"), call(2, "2026-12-12 13:01:00", 2000, 1000, 200, 0.02));

  const usage = await host.tools.invoke("甲", "usage_range", { from_call: 1, to_call: 2 });
  assert.equal(usage.ok, true, usage.text);
  const matched = /可归档时间范围: (\[\[.*\]\])/.exec(usage.text);
  assert.ok(matched, usage.text);
  const timeRanges = JSON.parse(matched[1]) as Array<[string, string]>;

  const preview = await host.tools.invoke("甲", "summarize_conversation", {
    time_ranges: timeRanges,
    preview: true,
    detail: "brief",
  });
  assert.equal(preview.ok, true, preview.text);
  assert.match(preview.text, /预览/);
  assert.equal(experience.summaries().length, 0, "preview 不落盘");

  const archived = await host.tools.invoke("甲", "summarize_conversation", {
    time_ranges: timeRanges,
    detail: "normal",
  });
  assert.equal(archived.ok, true, archived.text);
  assert.equal(experience.summaries().length, 1);

  const recalled = await host.tools.invoke("甲", "recall_topic", { time_ranges: timeRanges });
  assert.equal(recalled.ok, true, recalled.text);
  assert.match(recalled.text, /必须保留 A 约束/);
});
