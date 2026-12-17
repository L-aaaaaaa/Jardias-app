/**
 * 复刻参考实现的那条连续长会话（9 次用户输入串成一条链）。
 *
 * 与零散用例的区别：**自始至终只有一个角色**，所有指令按顺序进它的同一份历史，
 * 时策的补发、归档后的元认知、配置修改后的对方验证都落在这一条链上。
 *
 * 用法：npm run replica
 * 产出：character_data/复刻-佳递叶思/ 下的一整套文件，可在网页版直接打开看。
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSystemClock } from "../common/clock.ts";
import { createIPUFromConfig, loadIPUConfig } from "../config/ipu-config.ts";
import { DEFAULT_POLICY } from "../data-shape/config.ts";
import { createEchoIPU } from "../ipu/echo-ipu.ts";
import { createCharacterHost } from "../server/host.ts";

const CHARACTER = "复刻-佳递叶思";
const PILOT = "复刻-pilot";
const repoRoot = process.cwd();
const characterRoot = join(repoRoot, "character_data");
// 时策任务归框架调度，落在仓库根的 shice/，不随角色目录走。
const scheduleFile = join(repoRoot, "shice", "tasks.json");

const config = loadIPUConfig(join(repoRoot, "ipu_config.json"));
const bundle = createIPUFromConfig(config, {}, process.env);
if (!bundle.ipu) {
  console.error(`无法创建 ipu：${bundle.reason}`);
  process.exit(1);
}
console.log(`ipu: ${bundle.reason}`);

const host = createCharacterHost({
  rootDirectory: characterRoot,
  schedulerFilePath: scheduleFile,
  policy: DEFAULT_POLICY,
  ipu: bundle.ipu ?? createEchoIPU(),
  clock: createSystemClock(),
  workspaceDirectory: join(repoRoot, "workspace", "replica"),
  delegatedApproval: true,
  ipuConfig: config,
  environment: process.env,
  runtime: {
    provider: bundle.resolved?.provider ?? "unknown",
    ipu: bundle.resolved?.ipu ?? "unknown",
    model: bundle.resolved?.model,
  },
  catalog: config.providers.map((provider) => ({
    provider: provider.name,
    ipus: Object.entries(provider.ipus).map(([name, entry]) => ({
      name,
      model: typeof entry === "string" ? entry : entry.id,
      caps: typeof entry === "string" ? [] : entry.caps ?? [],
    })),
  })),
});

// 每次重跑都从干净的角色开始：角色目录与它的时策任务一起清掉。
const CLEANUP = [CHARACTER, PILOT, "角色2", "角色3", "科学家"];
if (existsSync(scheduleFile)) {
  const stored = JSON.parse(readFileSync(scheduleFile, "utf8")) as Array<{ characterName?: string }>;
  const kept = stored.filter((task) => !CLEANUP.includes(String(task.characterName ?? "")));
  writeFileSync(scheduleFile, JSON.stringify(kept, null, 2), "utf8");
}
for (const name of CLEANUP) {
  const directory = join(characterRoot, name);
  if (directory.startsWith(characterRoot) && host.reader.list().some((character) => character.name === name)) {
    rmSync(directory, { recursive: true, force: true });
  }
}
if (!host.reader.list().some((character) => character.name === CHARACTER)) {
  host.createCharacter({
    name: CHARACTER,
    title: "复刻演示",
    traits: "稳重、话少、按指令办事",
    systemPrompt: "你是佳递叶思。按用户指令行动，做完就汇报，不额外发挥。",
  });
}
if (!host.reader.list().some((character) => character.name === PILOT)) {
  host.createCharacter({
    name: PILOT,
    title: "调度者",
    systemPrompt: "你是 pilot，负责转达用户的问题并把答案带回。",
  });
}

// 清掉上一轮遗留的时策任务，否则旧 job 会在本次运行里突然触发。
for (const task of host.scheduler.list()) {
  if (CLEANUP.includes(task.characterName)) host.scheduler.cancel(task.id);
}
host.scheduler.start();
console.log(`角色就绪：${CHARACTER}、${PILOT}\n`);

let step = 0;
async function say(name: string, text: string): Promise<void> {
  step += 1;
  console.log(`\n──────── 第 ${step} 条用户输入 [${new Date().toLocaleTimeString("zh-CN")}] ────────`);
  console.log(`用户 → ${name}: ${text}`);
  const started = Date.now();
  // 角色可能正在跑时策触发的回合：等它跑完再发，而不是把这条输入丢掉。
  let outcome = await host.chat.send({ name, text });
  for (let attempt = 0; attempt < 240 && !outcome.ok && /正在处理中/.test(outcome.error ?? ""); attempt += 1) {
    await sleep(500);
    outcome = await host.chat.send({ name, text });
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (!outcome.ok) {
    console.log(`✘ 失败（${seconds}s）：${outcome.error}`);
    return;
  }
  console.log(`回复（${seconds}s）：${(outcome.reply ?? "").slice(0, 300)}`);
  const turn = host.lastTurnOf(CHARACTER);
  if (turn) {
    console.log(`智点：${turn.usage.totalIcp}（输入 ${turn.usage.inputIcp} / 思考 ${turn.usage.reasoningIcp} / 回答 ${turn.usage.answerIcp}）`);
  }
  // 给排队的时策一个空闲窗口：角色一直忙的话，到点的任务会永远被推迟。
  await sleep(3_000);
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

// ── 1. 科学家任务：先暴露次数歧义，让它回问，再补一句"2次"
await say(CHARACTER, "3 秒后问科学家一个关于量子力学的问题。");
await sleep(8000);
await say(CHARACTER, "2次");

// ── 2. 糖果任务：50 秒后每 2 秒一个，累计错过 1 次就改 10 秒间隔并补发，共 10 次
await say(CHARACTER, "50 秒后开始，每 2 秒说一个糖果名，共 10 次；如果累计错过 1 次，就改成每 10 秒一次，把错过的一起补上。");

// 不等时策跑完：紧接着让角色开始一段长对话。回合占着角色时，到点的任务会被
// 推迟并累计成"错过"，这正是参考实现里触发改频的那条路径。
console.log("\n……糖果任务已注册，立刻让角色进入长对话（时策会在它忙时积累错过）……");
await sleep(20_000);

// ── 3. 创建角色2，讨论价值本质，达成共识后汇报
await say(CHARACTER, "创建一个角色2，跟它讨论【价值的本质是什么】，达成共识后向我汇报结论。");

// ── 4. 把刚才的定时任务测试和价值本质讨论分别归档
await say(CHARACTER, "刚才的定时任务测试和价值本质讨论，分别归档。");

// ── 5. 归档状态下的元认知
await say(CHARACTER, "你说说在归档状态下，对前面两个话题的记忆是怎么样的。");

// ── 6. 创建角色3，讨论详细配置，选一个修改，对方验证效果
await say(CHARACTER, "创建角色3，跟它讨论详细配置，选一个修改，让对方验证效果。");

// ── 7. 回忆已摘要的价值话题
await say(CHARACTER, "之前你摘要的【价值的本质是什么】话题，回忆一下。");

// ── 8. pilot 代问：今天总共聊过哪些内容
await say(PILOT, "你问一下佳递叶思，我今天总共跟他聊过哪些内容，然后说说你的感想。");

// ── 收尾：把链路上的证据打印出来
console.log("\n════════ 复刻结果 ════════");
const experiencePath = join(characterRoot, CHARACTER, "experience.md");
console.log(`角色文档：${experiencePath}`);
console.log(`历史条数：${host.reader.history(CHARACTER).length}`);
const others = host.reader.list().map((item) => item.name);
console.log(`角色总数：${others.length}（${others.join("、")}）`);
console.log(`指标：${JSON.stringify(host.metrics())}`);
console.log("\n可用网页版打开 http://127.0.0.1:8090 查看该角色的四块上下文。");







