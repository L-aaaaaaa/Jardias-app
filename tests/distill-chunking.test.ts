import assert from "node:assert/strict";
import { test } from "node:test";
import { distillSummary } from "../src/experience/distill.ts";
import type { IPU } from "../src/ipu/ipu.ts";

function chunkedIpu(): { ipu: IPU; prompts: string[] } {
  const prompts: string[] = [];
  const ipu: IPU = {
    async complete(request) {
      prompts.push(request.prompt);
      if (request.prompt.includes("合并成一份覆盖整个区间")) {
        return `最终摘要：覆盖整个区间。${"结论与未决项。".repeat(100)}`;
      }
      if (/这是第 \d+\/\d+ 段/.test(request.prompt)) {
        return `本段摘要：保留结论、约束与未决项。${"细节。".repeat(40)}`;
      }
      return `单段摘要：保留结论。${"细节。".repeat(40)}`;
    },
  };
  return { ipu, prompts };
}

test("长原文分段提炼，再合并成覆盖全区的最终摘要", async () => {
  const { ipu, prompts } = chunkedIpu();
  const source = Array.from({ length: 6000 }, (_, index) => `第 ${index} 行：一段足够长的历史记录，包含过程和结论。`).join("\n");
  assert.ok(source.length > 60_000);
  const result = await distillSummary(ipu, {
    level: 1,
    kind: "history",
    sourceText: source,
    compressionRatio: 0.33,
  });
  assert.match(result.summary, /^【分段 1\//);
  assert.match(result.summary, /本段摘要/);
  assert.ok(prompts.length > 1, "应该发生分段提炼");
  assert.equal(result.sourceLength, source.length);
});

test("摘要输出像工具调用时重试，仍不合格就拒绝落盘", async () => {
  let calls = 0;
  const ipu: IPU = {
    async complete() {
      calls += 1;
      return `<｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke name="preview_page">`;
    },
  };
  await assert.rejects(
    () => distillSummary(ipu, {
      level: 1,
      kind: "history",
      sourceText: "足够的原文。".repeat(2000),
      compressionRatio: 0.33,
    }),
    /摘要输出不合格/,
  );
  assert.equal(calls, 2, "坏输出应该重试一次再拒绝");
});

test("长原文只回极短摘要时拒绝", async () => {
  const ipu: IPU = { async complete() { return "短。"; } };
  await assert.rejects(
    () => distillSummary(ipu, {
      level: 1,
      kind: "history",
      sourceText: "足够的原文。".repeat(20_000),
      compressionRatio: 0.33,
    }),
    /摘要输出不合格/,
  );
});

test("高度重复的长噪音允许短摘要，不被 500 字下限误杀", async () => {
  const ipu: IPU = {
    async complete() {
      return "重复工具输出，无信息量，可按噪音归档。".repeat(6);
    },
  };
  const result = await distillSummary(ipu, {
    level: 1,
    kind: "history",
    sourceText: "重复噪声。".repeat(50_000),
    compressionRatio: 0.12,
  });
  assert.match(result.summary, /重复工具输出/);
});

test("短原文允许 120 字以内摘要，不被 12% 比例压成 78 字", async () => {
  const text = "短原文事实。".repeat(34).slice(0, 239);
  const ipu: IPU = {
    async complete() {
      return "这段原文保留了核心事实，可按话题归档。".repeat(5);
    },
  };
  const result = await distillSummary(ipu, {
    level: 1,
    kind: "topic",
    sourceText: text,
    compressionRatio: 0.12,
  });
  assert.ok(result.summary.length > 78);
});

test("摘要略超上限时按更严格目标重试一次", async () => {
  let calls = 0;
  const prompts: string[] = [];
  const ipu: IPU = {
    async complete(request) {
      calls += 1;
      prompts.push(request.prompt);
      return calls === 1
        ? "结论。".repeat(1100)
        : "结论、约束、未决项与关键路径。".repeat(80);
    },
  };
  const result = await distillSummary(ipu, {
    level: 1,
    kind: "history",
    sourceText: "事实与结论。".repeat(1000),
    compressionRatio: 0.33,
  });
  assert.equal(calls, 2, "超限应重试一次");
  assert.match(prompts[1] ?? "", /必须压到.*字以内/);
  assert.ok(result.summary.length <= Math.floor(result.sourceLength * 0.33));
});
