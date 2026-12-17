import assert from "node:assert/strict";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import type { PyramidPolicy } from "../src/data-shape/config.ts";
import { createPyramid } from "../src/experience/pyramid.ts";
import { createLayerStore } from "../src/experience/layer-store.ts";

const policy: PyramidPolicy = { triggerRounds: 100, levelThreshold: 2, compressionRatio: 1, maxLevel: 3 };

function createFixture() {
  const directory = mkdtempSync(join(tmpdir(), "jardias3-index-"));
  const layerStore = createLayerStore({ directory, pyramid: "history" });
  const ipu = { async complete() { return "摘要"; } };
  const pyramid = createPyramid({ layerStore, ipu, policy, clock: createSteppingClock("2026-12-08 10:00:00") });
  return { directory, layerStore, pyramid };
}

test("容量：摘要跨层写入后，重新打开只按已有层级读取", async () => {
  const { directory, pyramid } = createFixture();
  await pyramid.archive({ sourceText: "第一段原文，足够长以便压缩。", sourceTime: [["2026-12-08 09:00:00", "2026-12-08 09:01:00"]] });
  await pyramid.archive({ sourceText: "第二段原文，也足够长。", sourceTime: [["2026-12-08 09:02:00", "2026-12-08 09:03:00"]] });

  const reopened = createLayerStore({ directory, pyramid: "history" });
  const levels = reopened.levels();
  assert.ok(levels.includes(1), `应包含 L1，实际 ${levels.join(",")}`);
  assert.deepEqual(levels, [...levels].sort((left, right) => left - right), "层级要按升序");

  const freshPyramid = createPyramid({ layerStore: reopened, ipu: { async complete() { return "摘要"; } }, policy, clock: createSteppingClock("2026-12-08 10:00:00") });
  assert.equal(freshPyramid.summaries().length, pyramid.summaries().length);
  assert.ok(freshPyramid.summaries().length >= 2);
});

test("容量：空层不会被当成有内容", () => {
  const { directory } = createFixture();
  const store = createLayerStore({ directory, pyramid: "history" });
  assert.deepEqual(store.levels(), []);
});

test("容量：同一文件没变时读取走缓存，写一次即可见", () => {
  const { directory, layerStore } = createFixture();
  assert.equal(layerStore.read(1).length, 0);
  layerStore.append({
    level: 1,
    pyramid: "history",
    summaryTime: "2026-12-08 10:00:00",
    sourceTime: [["2026-12-08 09:00:00", "2026-12-08 09:01:00"]],
    summary: "一条摘要",
  });
  assert.equal(layerStore.read(1).length, 1);
  assert.deepEqual(readdirSync(directory).length > 0, true);
});


