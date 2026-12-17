/**
 * 真实模型工具调用冒烟：看模型会不会按 ```` ```tool ```` 协议自己调工具。
 *
 * 用法：
 *   $env:DEEPSEEK_API_KEY = "sk-..."
 *   node src/demo/real-tools.ts
 *
 * 工作区里会放一个 notes.md；提问要求读出第二行。
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSystemClock } from "../common/clock.ts";
import { createIPUFromConfig, loadIPUConfig } from "../config/ipu-config.ts";
import { DEFAULT_POLICY } from "../data-shape/config.ts";
import { createCharacterHost } from "../server/host.ts";
import type { TurnEvent } from "../server/chat.ts";

const characterName = process.env.SMOKE_CHARACTER ?? "real-tools";
const characterDirectory = join(process.cwd(), "character_data", characterName);
const workspaceDirectory = join(process.cwd(), "workspace", "tools-smoke");

mkdirSync(workspaceDirectory, { recursive: true });
const notesPath = join(workspaceDirectory, "notes.md");
if (!existsSync(notesPath)) {
  writeFileSync(notesPath, "# 备忘\n\n- 第二行：交付日期是周五\n- 第三行：联系人小雨\n", "utf8");
}

const experiencePath = join(characterDirectory, "experience.md");
if (!existsSync(experiencePath)) {
  mkdirSync(characterDirectory, { recursive: true });
  writeFileSync(
    experiencePath,
    [
      "<!-- message0 -->",
      "",
      "# 系统提示词",
      "",
      "你是佳递叶思的一个角色。需要事实时先查工具，不要猜。",
      "",
      "<!-- message1 -->",
      "",
      "# 状态",
      "",
      "（暂无）",
      "",
      "<!-- message2 -->",
      "",
      "# 历史",
      "",
      "### 时间线摘要",
      "",
      "（暂无）",
      "",
      "### 话题摘要",
      "",
      "（暂无）",
      "",
      "### 文档摘要",
      "",
      "（暂无）",
      "",
      "## 近期对话原文",
      "",
      "（暂无）",
      "",
      "<!-- message3 -->",
      "",
      "# 本次用户消息",
      "",
      "（暂无）",
      "",
    ].join("\n"),
    "utf8",
  );
}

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
console.log("ipu:", bundle.resolved?.model);

const host = createCharacterHost({
  rootDirectory: join(process.cwd(), "character_data"),
  policy: DEFAULT_POLICY,
  ipu: bundle.ipu,
  clock: createSystemClock(),
  workspaceDirectory,
});

const events: TurnEvent[] = [];
const question = "工作区里的 notes.md 第二行写了什么？请用工具查，不要猜。";
const started = Date.now();
const outcome = await host.chat.send({ name: characterName, text: question }, (event) => {
  events.push(event);
  if (event.kind === "tool/call") console.log(`  → 调用 ${event.name}`);
  if (event.kind === "tool/result") console.log(`  ← ${event.name} ${event.ok ? "成功" : "失败"}：${event.text.slice(0, 80)}`);
});

console.log(`\n=== 提问 ===\n${question}`);
console.log(`\n=== 回复（${Date.now() - started}ms）===`);
console.log(outcome.ok ? outcome.reply : `失败：${outcome.error}`);
console.log(`\n=== 工具调用次数：${events.filter((event) => event.kind === "tool/call").length} ===`);
