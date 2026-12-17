import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

const A = "小说唯一锚点：灯塔在第七夜熄灭，守塔人听见海里有钟声。";
const B = "散文唯一锚点：母亲把最后一捧豌豆埋进土里，说等雨。";
const SUMMARY = `C1 摘要：${A}；${B}。`.repeat(8);

function createHost() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-c1-"));
  const ipu: IPU = { async complete() { return SUMMARY; } };
  const host = createCharacterHost({
    rootDirectory: root,
    policy: { ...DEFAULT_POLICY, compressionRatio: 0.5 },
    ipu,
    clock: createSteppingClock("2026-12-12 12:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const experience = host.experienceOf("甲");
  experience.appendMessage({ role: "user", text: `${A}\n${B}\n`.repeat(20), time: "2026-12-12 11:00:00" });
  experience.appendMessage({ role: "assistant", text: "已记录两条锚点。", time: "2026-12-12 11:00:10" });
  return { host, experience };
}

test("C1 全量归档：原文移出、摘要保留 A/B、recall 可恢复", async () => {
  const { host, experience } = createHost();
  const archived = await host.tools.invoke("甲", "summarize_conversation", {
    time_ranges: [["2026-12-12 11:00:00", "2026-12-12 11:00:10"]],
    detail: "normal",
  });
  assert.equal(archived.ok, true, archived.text);
  assert.equal(experience.summaries().length, 1);
  const summary = experience.summaries()[0].summary;
  assert.match(summary, /灯塔/);
  assert.match(summary, /豌豆/);

  const document = experience.document({ systemPrompt: "你是甲。" });
  const recent = document.recent.map((message) => message.text).join("\n");
  assert.doesNotMatch(recent, /灯塔在第七夜熄灭/);
  assert.doesNotMatch(recent, /最后一捧豌豆/);

  const recalled = await host.tools.invoke("甲", "recall_topic", {
    time_ranges: [["2026-12-12 11:00:00", "2026-12-12 11:00:10"]],
  });
  assert.equal(recalled.ok, true, recalled.text);
  assert.match(recalled.text, /灯塔在第七夜熄灭/);
  assert.match(recalled.text, /最后一捧豌豆/);
});
