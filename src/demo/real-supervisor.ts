/**
 * 真实模型监理审查冒烟：看模型会不会按固定格式给结论。
 *
 * 用法：node src/demo/real-supervisor.ts
 *
 * 重点看两件事：格式是否守得住、结论是否合理（含糊必须落到"打回"）。
 */

import { join } from "node:path";
import { createSystemClock } from "../common/clock.ts";
import { createIPUFromConfig, loadIPUConfig } from "../config/ipu-config.ts";
import { DEFAULT_POLICY } from "../data-shape/config.ts";
import { createCharacterHost } from "../server/host.ts";
import type { WorkReport } from "../multi-character/supervisor.ts";

const config = loadIPUConfig(process.env.IPU_CONFIG ?? join(process.cwd(), "ipu_config.json"));
const bundle = createIPUFromConfig(
  config,
  { provider: process.env.JARDIAS_PROVIDER, ipu: process.env.JARDIAS_IPU },
  process.env,
);
if (!bundle.ipu) {
  console.error("没有可用的真实 ipu：", bundle.reason);
  process.exit(1);
}

const host = createCharacterHost({
  rootDirectory: join(process.cwd(), "character_data"),
  policy: DEFAULT_POLICY,
  ipu: bundle.ipu,
  clock: createSystemClock(),
  workspaceDirectory: join(process.cwd(), "workspace"),
});

const reports: WorkReport[] = [
  {
    characterName: "demo-执行角色",
    task: "在 notes.md 里加一行交付日期",
    changes: ["notes.md 第 3 行"],
    verification: ["git_diff 看过改动", "read_file 复查过"],
    risks: [],
  },
  {
    characterName: "demo-执行角色",
    task: "修一个登录 bug",
    changes: ["auth.ts"],
    verification: ["应该没问题"],
    risks: [],
  },
];

for (const report of reports) {
  const started = Date.now();
  const verdict = await host.review(report);
  console.log(`\n=== 汇报：${report.task}（${Date.now() - started}ms）===`);
  console.log("结论：", verdict.verdict);
  console.log("理由：", verdict.reasons.join("；") || "（无）");
  console.log("汇总：", verdict.summary || "（无）");
  console.log("原文前 120 字：", verdict.raw.slice(0, 120).replace(/\n/g, " / "));
}

