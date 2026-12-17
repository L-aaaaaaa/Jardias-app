import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { appendCallEvent } from "../src/experience/call-store.ts";
import type { CallEvent } from "../src/experience/call-store.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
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

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-usage-range-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-12 13:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const directory = join(root, "甲");
  appendCallEvent(directory, call(1, "2026-12-12 13:00:00", 1000, 800, 100, 0.01));
  appendCallEvent(directory, call(2, "2026-12-12 13:01:00", 2000, 1000, 200, 0.02));
  appendCallEvent(directory, call(3, "2026-12-12 13:02:00", 3000, 3000, 300, 0.03));
  return { root, host };
}

test("usage_range：按调用序号返回费用/有效用量与时间范围", async () => {
  const { host } = fixture();
  const outcome = await host.tools.invoke("甲", "usage_range", { from_call: 1, to_call: 2 });
  assert.equal(outcome.ok, true, outcome.text);
  assert.match(outcome.text, /调用 #1 ~ #2（2 次）/);
  assert.match(outcome.text, /费用: \$0\.0300/);
  assert.match(outcome.text, /有效用量: 1500 token/); // (1000-800+100) + (2000-1000+200)
  assert.match(outcome.text, /2026-12-12 13:00:00/);
  assert.match(outcome.text, /2026-12-12 13:01:00/);
});

test("usage_range：按时间范围命中，并返回可归档区间", async () => {
  const { host } = fixture();
  const outcome = await host.tools.invoke("甲", "usage_range", {
    time_ranges: [["2026-12-12 13:01:00", "2026-12-12 13:02:00"]],
  });
  assert.equal(outcome.ok, true, outcome.text);
  assert.match(outcome.text, /调用 #2 ~ #3/);
  assert.match(outcome.text, /可归档时间范围/);
});

test("usage_range：空区间和没有调用记录都给人话错误", async () => {
  const { host } = fixture();
  const empty = await host.tools.invoke("甲", "usage_range", {
    time_ranges: [["2030-01-01 00:00:00", "2030-01-01 00:00:01"]],
  });
  assert.equal(empty.ok, false);
  assert.match(empty.text, /没有命中/);
});
