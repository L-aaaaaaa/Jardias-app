/**
 * 真实模型冒烟：用配置里的供应商与模型跑一轮，打印回复与落盘的经验文档。
 *
 * 用法：
 *   $env:DEEPSEEK_API_KEY = "sk-..."
 *   node src/demo/real-turn.ts "你好，用一句话说明你现在能看到什么"
 *
 * 只有这一处会真的花钱，所以默认只跑一轮。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSystemClock } from "../common/clock.ts";
import { createIPUFromConfig, describeIPUBundle, loadIPUConfig } from "../config/ipu-config.ts";
import { DEFAULT_POLICY } from "../data-shape/config.ts";
import { createEchoIPU } from "../ipu/echo-ipu.ts";
import { createCharacterHost } from "../server/host.ts";

const characterName = process.env.SMOKE_CHARACTER ?? "real-smoke";
const question = process.argv[2] ?? "你好，用一句话说明你现在能看到些什么。";
const characterDirectory = join(process.cwd(), "character_data", characterName);

function seed(): void {
  const filePath = join(characterDirectory, "experience.md");
  if (existsSync(filePath)) return;
  mkdirSync(characterDirectory, { recursive: true });
  writeFileSync(
    filePath,
    [
      "<!-- message0 -->",
      "",
      "# 系统提示词",
      "",
      "你是佳递叶思的一个角色。说话简洁，不寒暄。",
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

seed();

const config = loadIPUConfig(process.env.IPU_CONFIG ?? join(process.cwd(), "ipu_config.json"));
const bundle = createIPUFromConfig(
  config,
  { provider: process.env.JARDIAS_PROVIDER, ipu: process.env.JARDIAS_IPU },
  process.env,
);
console.log("ipu:", describeIPUBundle(bundle));
if (!bundle.ipu) process.exit(1);

const host = createCharacterHost({
  rootDirectory: join(process.cwd(), "character_data"),
  policy: DEFAULT_POLICY,
  ipu: bundle.ipu,
  clock: createSystemClock(),
  workspaceDirectory: join(process.cwd(), "workspace"),
});

const started = Date.now();
const outcome = await host.chat.send({ name: characterName, text: question });
const elapsed = Date.now() - started;

console.log("\n=== 提问 ===");
console.log(question);
console.log(`\n=== 回复（${elapsed}ms）===`);
console.log(outcome.ok ? outcome.reply : `失败：${outcome.error}`);

const markdown = readFileSync(join(characterDirectory, "experience.md"), "utf8");
const block2 = markdown.split("<!-- message2 -->")[1]?.split("<!-- message3 -->")[0] ?? "";
console.log("\n=== 块 1（模型看到的过去）===");
console.log(block2.trim());
console.log("\n经验文档：", join(characterDirectory, "experience.md"));

void createEchoIPU;
