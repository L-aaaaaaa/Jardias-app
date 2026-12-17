import assert from "node:assert/strict";
import { test } from "node:test";
import { SUPERVISOR_ROLE } from "../src/character/roles.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";
import { parseReviewVerdict, renderWorkReport, reviewWorkReport } from "../src/multi-character/supervisor.ts";
import { createSupervisorTools } from "../src/tool/supervisor-tools.ts";
import type { ToolContext } from "../src/tool/registry.ts";
import { createToolRegistry } from "../src/tool/registry.ts";
import type { ExperienceService } from "../src/plugins/experience-plugin.ts";

const context: ToolContext = { characterName: "执行者", experience: {} as ExperienceService };

const report = {
  task: "把 README 的错别字改掉",
  changes: ["README.md 第 3 行"],
  verification: ["read_file 复查过"],
  risks: ["没跑测试"],
};

test("工作汇报：四段齐全，缺失项写明未说明", () => {
  const text = renderWorkReport(report);
  assert.match(text, /任务：把 README 的错别字改掉/);
  assert.match(text, /改动：README\.md 第 3 行/);
  assert.match(text, /验证：read_file 复查过/);
  assert.match(text, /风险：没跑测试/);
  const bare = renderWorkReport({ task: "空汇报", changes: [], verification: [] });
  assert.match(bare, /改动：（未说明）/);
  assert.match(bare, /风险：（未说明）/);
});

test("结论解析：含糊一律打回", () => {
  assert.equal(parseReviewVerdict("结论：通过").verdict, "通过");
  assert.equal(parseReviewVerdict("结论：打回").verdict, "打回");
  assert.equal(parseReviewVerdict("我觉得还行").verdict, "打回");
  assert.equal(parseReviewVerdict("").verdict, "打回");
  const detailed = parseReviewVerdict("结论：打回\n理由：没有验证\n理由：改了无关文件\n汇总：返工");
  assert.deepEqual(detailed.reasons, ["没有验证", "改了无关文件"]);
  assert.equal(detailed.summary, "返工");
});

test("监理审查：把审查标准一起发给模型", async () => {
  const ipu = createFakeIPU(["结论：通过\n理由：改动最小\n汇总：可以合并"]);
  const verdict = await reviewWorkReport({ ipu }, report);
  assert.equal(verdict.verdict, "通过");
  assert.equal(verdict.summary, "可以合并");
  assert.match(ipu.calls[0].prompt, /审查标准/);
  assert.match(ipu.calls[0].prompt, /工作汇报/);
  assert.match(ipu.calls[0].prompt, /没跑测试/);
});

test("report_work 工具：不通过时返回可执行的理由", async () => {
  const ipu = createFakeIPU(["结论：打回\n理由：验证不充分\n汇总：补一次运行再报"]);
  const registry = createToolRegistry(createSupervisorTools({ ipu }));
  const outcome = await registry.invoke("report_work", context, {
    task: "改错别字",
    changes: "README.md",
    verification: "看了一眼",
  });
  assert.equal(outcome.ok, false);
  assert.match(outcome.text, /审查结论：打回/);
  assert.match(outcome.text, /- 验证不充分/);
  assert.match(outcome.text, /汇总：补一次运行再报/);
});

test("report_work 工具：通过时返回通过", async () => {
  const ipu = createFakeIPU(["结论：通过\n理由：有验证\n汇总：完成"]);
  const registry = createToolRegistry(createSupervisorTools({ ipu }));
  const outcome = await registry.invoke("report_work", context, {
    task: "改错别字",
    changes: "README.md",
    verification: "read_file 复查",
  });
  assert.equal(outcome.ok, true);
  assert.match(outcome.text, /审查结论：通过/);
});

test("监理提示词里写死了四条标准与固定输出格式", () => {
  assert.match(SUPERVISOR_ROLE.systemPrompt, /任务是否真的完成/);
  assert.match(SUPERVISOR_ROLE.systemPrompt, /改动是否最小/);
  assert.match(SUPERVISOR_ROLE.systemPrompt, /验证是否真实/);
  assert.match(SUPERVISOR_ROLE.systemPrompt, /风险是否交代/);
  assert.match(SUPERVISOR_ROLE.systemPrompt, /结论：通过 或 结论：打回/);
});

