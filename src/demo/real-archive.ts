/**
 * 真实模型归档冒烟：对最近一段历史调 archive_memory，看能不能真的提炼出摘要。
 *
 * 用法：
 *   $env:DEEPSEEK_API_KEY = "sk-..."
 *   node src/demo/real-archive.ts [角色名]
 *
 * 重点看两件事：摘要有没有真的变短（压缩比校验）、块 1 有没有换成摘要。
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createSystemClock } from "../common/clock.ts";
import { createIPUFromConfig, loadIPUConfig } from "../config/ipu-config.ts";
import { DEFAULT_POLICY } from "../data-shape/config.ts";
import { createCharacterHost } from "../server/host.ts";

const characterName = process.argv[2] ?? process.env.SMOKE_CHARACTER ?? "real-smoke";
const characterDirectory = join(process.cwd(), "character_data", characterName);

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

const experience = host.experienceOf(characterName);
const history = experience.history();
if (history.length === 0) {
  console.error("这个角色还没有历史，先跑 src/demo/real-turn.ts");
  process.exit(1);
}
const range: [string, string] = [history[0].time, history[history.length - 1].time];
console.log(`归档区间：${range[0]} ~ ${range[1]}（${history.length} 条消息）`);

const started = Date.now();
const outcome = await host.tools.invoke(characterName, "summarize_conversation", { time_ranges: [range] });
console.log(`\n=== archive_memory（${Date.now() - started}ms）===''`);
console.log("ok =", outcome.ok);
console.log(outcome.text);

const markdown = readFileSync(join(characterDirectory, "experience.md"), "utf8");
const block2 = markdown.split("<!-- message2 -->")[1]?.split("<!-- message3 -->")[0] ?? "";
console.log("\n=== 块 1 ===");
console.log(block2.trim());

const layerPath = join(characterDirectory, "summaries", "历史摘要", "L1.json");
console.log("\n=== L1 层文件 ===");
console.log(readFileSync(layerPath, "utf8"));

