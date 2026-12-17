/**
 * 命令行入口：跑一段脚本化对话，真实落盘历史、层文件与经验文档。
 *
 * 用法：node src/main.ts [轮数]
 * 产物：character_data/cli-演示角色/{history.json, experience.md, summaries/历史摘要/L*.json}
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createApplication } from "./app.ts";
import { createSteppingClock } from "./common/clock.ts";
import type { PyramidPolicy } from "./data-shape/config.ts";
import { createFakeIPU } from "./ipu/fake-ipu.ts";
import { CHARACTER_DATA_FILES } from "./character/character-paths.ts";

const policy: PyramidPolicy = { triggerRounds: 2, levelThreshold: 2, compressionRatio: 0.33, maxLevel: 3 };
const characterDirectory = join(process.cwd(), "character_data", "cli-演示角色");
const roundCount = Number(process.argv[2] ?? 6);

mkdirSync(characterDirectory, { recursive: true });

const ipu = createFakeIPU([
  "两轮测试全部正常。",
  "两轮测试全部正常。",
  "四轮均正常",
  "两轮测试全部正常。",
  "连接测试话题：六轮全部正常。",
]);
const clock = createSteppingClock("2026-07-29 22:43:55");
const application = await createApplication({ characterDirectory, policy, ipu, clock });
const { experience } = application;

console.log("轮次 | 注入摘要 | 原文区 | 本轮新产物");
console.log("-----|----------|--------|------------");

for (let round = 1; round <= roundCount; round += 1) {
  const outcome = await experience.runRound({ userText: `测试对话 ${round}`, assistantText: "连接正常，可以继续下一步。" });
  const document = experience.document({ systemPrompt: "你是测试员", userMessage: `第 ${round} 轮结束` });
  experience.persist({ systemPrompt: "你是测试员", userMessage: `第 ${round} 轮结束` });
  const injected = document.timeline.map((entry) => `L${entry.level}`).join("+") || "（暂无）";
  const created = outcome.archived.map((entry) => `L${entry.level}`).join("+") || "—";
  console.log(`${String(round).padEnd(4)} | ${injected.padEnd(8)} | ${String(document.recent.length).padEnd(6)} | ${created}`);
}

console.log("\n=== 话题归档（只建索引，不动原文）===");
const topic = await experience.archiveTopic({
  label: "连接测试",
  timeRanges: [["2026-07-29 22:43:55", "2026-07-29 22:44:06"]],
});
console.log(topic.ok ? `已建立话题索引：${topic.entries[0].summary}` : `话题归档失败：${topic.error}`);
experience.persist({ systemPrompt: "你是测试员", userMessage: "现在几点了？" });

console.log("\n=== 拼装后的消息 ===");
for (const [index, message] of experience.messages({ systemPrompt: "你是测试员", userMessage: "现在几点了？" }).entries()) {
  console.log(`message${index}: ${message.role} / ${message.content.length} 字`);
}

console.log("\n=== 产物 ===");
console.log(join(characterDirectory, CHARACTER_DATA_FILES.experience));
console.log(join(characterDirectory, CHARACTER_DATA_FILES.summaries, "历史摘要"));

await application.stop();
