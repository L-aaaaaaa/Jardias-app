import assert from "node:assert/strict";
import { test } from "node:test";
import { formatScheduleSystemTrigger, formatScheduleTrigger } from "../src/shice/trigger.ts";

function event(missed: number[], delaySeconds = 0) {
  return {
    task: { id: "abc12345", label: "说一颗糖果", characterName: "糖果", timestamps: [], firedIndices: [] },
    index: 7,
    total: 10,
    delaySeconds,
    missed,
    remaining: 3,
    now: "2026-12-08 15:10:25",
  } as never;
}

test("触发文案：与参考实现一致的 system_trigger 与 user 文本", () => {
  assert.equal(
    formatScheduleTrigger(event([1, 2])),
    [
      "【时策任务触发 15:10:25】",
      "本次行动：说一颗糖果",
      "【本次为第 7 项 时策任务，共10项，错过  #1未补、#2未补，剩余 3项】",
    ].join("\n"),
  );
  assert.equal(
    formatScheduleSystemTrigger(event([1, 2], 1)),
    "[时策任务 | 第 7/10 个 | 延迟 1s | 错过: #1, #2（共 2 个） | 剩余 3]\n说一颗糖果",
  );
});

test("触发文案：没有错过时不显示错过列表，延迟 0 不显示延迟", () => {
  assert.equal(
    formatScheduleTrigger(event([])),
    ["【时策任务触发 15:10:25】", "本次行动：说一颗糖果", "【本次为第 7 项 时策任务，共10项，没有错过的任务，剩余 3项】"].join("\n"),
  );
  assert.equal(
    formatScheduleSystemTrigger(event([])),
    "[时策任务 | 第 7/10 个 | 剩余 3]\n说一颗糖果",
  );
});

