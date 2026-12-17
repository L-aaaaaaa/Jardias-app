import assert from "node:assert/strict";
import { test } from "node:test";
import type { HistoryMessage } from "../src/data-shape/message.ts";
import type { SummaryEntry } from "../src/data-shape/summary.ts";
import { computeCoverage } from "../src/experience/coverage.ts";

const history: HistoryMessage[] = [
  { id: 0, role: "user", text: "A1", time: "2026-08-01 10:00:00" },
  { id: 1, role: "assistant", text: "a1", time: "2026-08-01 10:00:30" },
  { id: 2, role: "user", text: "B", time: "2026-08-01 10:01:00" },
  { id: 3, role: "assistant", text: "b", time: "2026-08-01 10:01:30" },
  { id: 4, role: "user", text: "A2", time: "2026-08-01 10:02:00" },
  { id: 5, role: "assistant", text: "a2", time: "2026-08-01 10:02:30" },
];

function summary(level: number, sourceTime: Array<[string, string]>, text: string): SummaryEntry {
  return {
    level,
    pyramid: "history",
    summaryTime: "2026-08-01 10:03:00",
    sourceTime,
    summary: text,
  };
}

test("没有摘要时原文区是全部历史", () => {
  const result = computeCoverage({ summaries: [], history });
  assert.deepEqual(result.injected, []);
  assert.deepEqual(
    result.recent.map((message) => message.id),
    [0, 1, 2, 3, 4, 5],
  );
});

test("一条 L1 覆盖的区间从原文区消失", () => {
  const result = computeCoverage({
    summaries: [summary(1, [["2026-08-01 10:00:00", "2026-08-01 10:00:30"]], "A1 段")],
    history,
  });
  assert.equal(result.injected.length, 1);
  assert.deepEqual(
    result.recent.map((message) => message.id),
    [2, 3, 4, 5],
  );
});

test("L2 覆盖 L1 后，L1 不再注入", () => {
  const lower = summary(1, [["2026-08-01 10:00:00", "2026-08-01 10:00:30"]], "A1 段");
  const lower2 = summary(1, [["2026-08-01 10:01:00", "2026-08-01 10:01:30"]], "B 段");
  const upper = summary(
    2,
    [
      ["2026-08-01 10:00:00", "2026-08-01 10:00:30"],
      ["2026-08-01 10:01:00", "2026-08-01 10:01:30"],
    ],
    "A1 与 B",
  );
  const result = computeCoverage({ summaries: [lower, lower2, upper], history });
  assert.deepEqual(
    result.injected.map((entry) => entry.summary),
    ["A1 与 B"],
  );
  assert.deepEqual(
    result.recent.map((message) => message.id),
    [4, 5],
  );
});

test("多区间摘要只覆盖自己的区间，中间的缺口回到原文区", () => {
  const multiRange = summary(
    2,
    [
      ["2026-08-01 10:00:00", "2026-08-01 10:00:30"],
      ["2026-08-01 10:02:00", "2026-08-01 10:02:30"],
    ],
    "A 的两段",
  );
  const result = computeCoverage({ summaries: [multiRange], history });
  assert.deepEqual(
    result.injected.map((entry) => entry.summary),
    ["A 的两段"],
  );
  assert.deepEqual(
    result.recent.map((message) => message.id),
    [2, 3],
  );
});

test("同层多条摘要按时间升序注入，区间不重复覆盖", () => {
  const first = summary(1, [["2026-08-01 10:01:00", "2026-08-01 10:01:30"]], "B 段");
  const second = summary(1, [["2026-08-01 10:00:00", "2026-08-01 10:00:30"]], "A1 段");
  const result = computeCoverage({ summaries: [first, second], history });
  assert.deepEqual(
    result.injected.map((entry) => entry.summary),
    ["A1 段", "B 段"],
  );
  assert.deepEqual(result.covered, [
    ["2026-08-01 10:00:00", "2026-08-01 10:00:30"],
    ["2026-08-01 10:01:00", "2026-08-01 10:01:30"],
  ]);
});

test("区间集合不变量：covered ∪ 原文区 = 全部历史时间点", () => {
  const result = computeCoverage({
    summaries: [summary(1, [["2026-08-01 10:01:00", "2026-08-01 10:01:30"]], "B 段")],
    history,
  });
  const coveredIds = history.filter((message) => !result.recent.includes(message)).map((message) => message.id);
  assert.deepEqual(coveredIds, [2, 3]);
});
