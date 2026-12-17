import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { createExperienceStore } from "../src/experience/experience-store.ts";
import { createHistoryStore } from "../src/experience/history-store.ts";
import { createLayerStore } from "../src/experience/layer-store.ts";
import { recallMemory } from "../src/experience/recall.ts";
import { renderExperience } from "../src/experience/render-experience.ts";
import type { ExperienceDocument } from "../src/data-shape/experience.ts";

function createFixture() {
  const directory = mkdtempSync(join(tmpdir(), "jardias3-recall-"));
  const historyStore = createHistoryStore(join(directory, "history.json"));
  const rows: Array<[("user" | "assistant"), string, string]> = [
    ["user", "A1", "2026-08-01 10:00:00"],
    ["assistant", "a1", "2026-08-01 10:00:30"],
    ["user", "A2", "2026-08-01 10:01:00"],
    ["assistant", "a2", "2026-08-01 10:01:30"],
    ["user", "B", "2026-08-01 10:02:00"],
    ["assistant", "b", "2026-08-01 10:02:30"],
    ["user", "A3", "2026-08-01 10:03:00"],
    ["assistant", "a3", "2026-08-01 10:03:30"],
  ];
  for (const [role, text, time] of rows) historyStore.append({ role, text, time });
  return { directory, historyStore, clock: createSteppingClock("2026-08-03 11:41:12") };
}

test("单段召回：两条工具消息，工具返回用当前时间、原文消息用原文时间", () => {
  const fixture = createFixture();
  const outcome = recallMemory(
    { historyStore: fixture.historyStore, clock: fixture.clock },
    { timeRanges: [["2026-08-01 10:00:00", "2026-08-01 10:01:30"]] },
  );
  assert.equal(outcome.ok, true);
  assert.equal(outcome.entries.length, 2);
  assert.equal(outcome.entries[0].role, "tool");
  assert.equal(outcome.entries[0].time, "2026-08-03 11:41:12");
  assert.match(outcome.entries[0].text, /^\[tool_call: recall_topic\]/);
  assert.equal(outcome.entries[1].time, "2026-08-01 10:00:00");
  assert.match(outcome.entries[1].text, /A1[\s\S]*a1[\s\S]*A2[\s\S]*a2/);
});

test("召回产物渲染后外层用 4 个反引号，内层保留 3 个", () => {
  const fixture = createFixture();
  const outcome = recallMemory(
    { historyStore: fixture.historyStore, clock: fixture.clock },
    { timeRanges: [["2026-08-01 10:00:00", "2026-08-01 10:00:30"]] },
  );
  const document: ExperienceDocument = {
    systemPrompt: "身份",
    state: "",
    timeline: [],
    topics: [],
    documents: [],
    recent: [],
    transient: outcome.entries,
    userMessage: null,
  };
  const markdown = renderExperience(document);
  assert.match(markdown, /````text/);
  assert.match(markdown, /```text/);
  assert.match(markdown, /### \[2026-08-03 11:41:12\] tool/);
});

test("多段区间按传入顺序渲染，用 --- 分隔，不按时间合并", () => {
  const fixture = createFixture();
  const outcome = recallMemory(
    { historyStore: fixture.historyStore, clock: fixture.clock },
    {
      timeRanges: [
        ["2026-08-01 10:00:00", "2026-08-01 10:01:30"],
        ["2026-08-01 10:03:00", "2026-08-01 10:03:30"],
      ],
    },
  );
  assert.equal(outcome.ok, true);
  assert.match(outcome.entries[0].text, /2 个区间、6 条原文/);
  assert.match(outcome.entries[1].text, /---/);
  const firstSegment = outcome.entries[1].text.indexOf("A1");
  const secondSegment = outcome.entries[1].text.indexOf("A3");
  assert.ok(firstSegment < secondSegment);
});

test("区间重叠时同一条原文只出现一次", () => {
  const fixture = createFixture();
  const outcome = recallMemory(
    { historyStore: fixture.historyStore, clock: fixture.clock },
    {
      timeRanges: [
        ["2026-08-01 10:00:00", "2026-08-01 10:01:30"],
        ["2026-08-01 10:01:00", "2026-08-01 10:02:30"],
      ],
    },
  );
  assert.equal(outcome.ok, true);
  const occurrences = outcome.entries[1].text.match(/A2/g) ?? [];
  assert.equal(occurrences.length, 1);
});

test("无命中：说人话错误，指向块 2 的 source_time，不暴露 traceback", () => {
  const fixture = createFixture();
  const outcome = recallMemory(
    { historyStore: fixture.historyStore, clock: fixture.clock },
    { timeRanges: [["2099-01-01 00:00:00", "2099-01-01 00:00:01"]] },
  );
  assert.equal(outcome.ok, false);
  assert.equal(outcome.entries.length, 1);
  assert.match(outcome.entries[0].text, /source_time/);
  assert.doesNotMatch(outcome.entries[0].text, /Error|at Object|\.ts:/);
});

test("时间格式非法与参数全空都给出明确提示", () => {
  const fixture = createFixture();
  const bad = recallMemory(
    { historyStore: fixture.historyStore, clock: fixture.clock },
    { timeRanges: [["not-a-timestamp", "2026-08-01 10:00:00"]] },
  );
  assert.equal(bad.ok, false);
  assert.match(bad.entries[0].text, /YYYY-MM-DD HH:MM:SS/);
  const empty = recallMemory({ historyStore: fixture.historyStore, clock: fixture.clock }, { timeRanges: [] });
  assert.equal(empty.ok, false);
  assert.match(empty.entries[0].text, /source_time/);
});

test("只读：召回不写历史、不动层文件、不触发归档", () => {
  const fixture = createFixture();
  const layerStore = createLayerStore({ directory: join(fixture.directory, "summaries"), pyramid: "history" });
  layerStore.append({
    level: 1,
    pyramid: "history",
    summaryTime: "2026-08-01 10:04:00",
    sourceTime: [["2026-08-01 10:00:00", "2026-08-01 10:01:30"]],
    summary: "A 的前两轮",
  });
  const historyBefore = fixture.historyStore.readAll();
  const layerBefore = layerStore.read(1);
  recallMemory(
    { historyStore: fixture.historyStore, clock: fixture.clock },
    { timeRanges: [["2026-08-01 10:00:00", "2026-08-01 10:04:00"]] },
  );
  assert.deepEqual(fixture.historyStore.readAll(), historyBefore);
  assert.deepEqual(layerStore.read(1), layerBefore);
  assert.equal(layerStore.read(2).length, 0);
});

test("临时性：不注入时不出现召回内容，注入时才出现", () => {
  const fixture = createFixture();
  const outcome = recallMemory(
    { historyStore: fixture.historyStore, clock: fixture.clock },
    { timeRanges: [["2026-08-01 10:00:00", "2026-08-01 10:00:30"]] },
  );
  const base: ExperienceDocument = {
    systemPrompt: "身份",
    state: "",
    timeline: [],
    topics: [],
    documents: [],
    recent: fixture.historyStore.readAll(),
    transient: [],
    userMessage: null,
  };
  const experienceStore = createExperienceStore(join(fixture.directory, "experience.md"));
  experienceStore.write(renderExperience(base));
  assert.doesNotMatch(experienceStore.read() as string, /\[tool_call: recall_topic\]/);
  experienceStore.write(renderExperience({ ...base, transient: outcome.entries }));
  assert.match(experienceStore.read() as string, /\[tool_call: recall_topic\]/);
  assert.equal(existsSync(join(fixture.directory, "summaries", "L2")), false);
});


