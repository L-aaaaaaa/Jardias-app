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

function event(index: number, at: string): CallEvent {
  return {
    id: `call-${index}`,
    character: "甲",
    turnId: `turn-${index}`,
    at,
    kind: "chat",
    inputTokens: 1000,
    cachedInputTokens: 500,
    outputTokens: 100,
    reasoningTokens: 0,
    inputIcp: 0,
    cachedInputIcp: 0,
    reasoningIcp: 0,
    answerIcp: 0,
    totalIcp: 0,
    costUsd: 0.001,
    latencyMs: 1,
    round: 1,
  };
}

test("L2 串联：早期约束 → 大量过程 → 归档 → 无关话题 → 回忆 → 继续决策", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-usage-chain-"));
  const ipu: IPU = { async complete() { return "保留 A/B 约束与 C 未决项。"; } };
  const host = createCharacterHost({
    rootDirectory: root,
    policy: { ...DEFAULT_POLICY, compressionRatio: 1 },
    ipu,
    clock: createSteppingClock("2026-12-12 14:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const experience = host.experienceOf("甲");
  experience.appendMessage({ role: "user", text: "A 约束：不许新增依赖。", time: "2026-12-12 13:00:00" });
  experience.appendMessage({ role: "assistant", text: "记录 A。", time: "2026-12-12 13:00:10" });
  experience.appendMessage({ role: "user", text: "B 约束：日志必须脱敏。", time: "2026-12-12 13:01:00" });
  experience.appendMessage({ role: "assistant", text: "记录 B。", time: "2026-12-12 13:01:10" });
  experience.appendMessage({ role: "tool", text: "大量过程性日志".repeat(200), time: "2026-12-12 13:02:00", toolName: "read_file" });
  experience.appendMessage({ role: "assistant", text: "C 未决：保留期取 30 天还是 7 天。", time: "2026-12-12 13:02:10" });
  experience.appendMessage({ role: "user", text: "先聊点别的。", time: "2026-12-12 13:03:00" });
  experience.appendMessage({ role: "assistant", text: "好。", time: "2026-12-12 13:03:10" });
  for (let index = 1; index <= 6; index += 1) {
    appendCallEvent(join(root, "甲"), event(index, `2026-12-12 13:0${index - 1}:00`));
  }

  const usage = await host.tools.invoke("甲", "usage_range", { from_call: 1, to_call: 5 });
  assert.equal(usage.ok, true, usage.text);
  const matched = /可归档时间范围: (\[\[.*\]\])/.exec(usage.text);
  assert.ok(matched, usage.text);
  const range = JSON.parse(matched[1]) as Array<[string, string]>;
  const preview = await host.tools.invoke("甲", "summarize_conversation", {
    time_ranges: range,
    preview: true,
  });
  assert.equal(preview.ok, true, preview.text);
  const archived = await host.tools.invoke("甲", "summarize_conversation", {
    time_ranges: range,
    detail: "normal",
  });
  assert.equal(archived.ok, true, archived.text);

  const recalled = await host.tools.invoke("甲", "recall_topic", { time_ranges: range });
  assert.equal(recalled.ok, true, recalled.text);
  assert.match(recalled.text, /A 约束/);
  assert.match(recalled.text, /B 约束/);
  assert.match(recalled.text, /C 未决/);
});
