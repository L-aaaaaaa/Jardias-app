#!/usr/bin/env node
/**
 * 生成一个“归因复现”角色（确定性记录，不依赖真实模型/网络）：
 * 一次演练对话里让每种已知归因各触发一次，并带上可用于深度分析的两份上下文快照。
 *
 * 用法：
 *   node plugins/builtin-dsh/usage/tools/repro-attribution-scenario.mjs
 *   node plugins/builtin-dsh/usage/tools/repro-attribution-scenario.mjs --force
 *   node plugins/builtin-dsh/usage/tools/repro-attribution-scenario.mjs --character 归因复现2
 *
 * 为什么要合成而不是直接聊天：cache-expired 需要等一小时以上，tools-changed 需要改常驻工具，
 * model-changed 需要切模型，unknown 需要构造解释不了的低命中；用真实对话无法稳定一次触发全部，
 * 所以用同一条归因代码、真实 calls.jsonl / 快照格式生成可重复的验收记录。
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApplication } from "../../../../src/app.ts";
import { characterRuntimeDirectoryOf } from "../../../../src/character/character-paths.ts";
import { createSteppingClock } from "../../../../src/common/clock.ts";
import { createFakeIPU } from "../../../../src/ipu/fake-ipu.ts";
import { attributeCacheMisses } from "../cache-attribution.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, "../../../..");
const characterFlag = process.argv.indexOf("--character");
const CHARACTER = characterFlag !== -1 && process.argv[characterFlag + 1]
  ? String(process.argv[characterFlag + 1]).trim()
  : "归因复现";
const FORCE = process.argv.includes("--force");
const characterRoot = process.env.CHARACTER_ROOT
  ? resolve(process.env.CHARACTER_ROOT)
  : join(PROJECT_ROOT, "character_data");
const directory = join(characterRoot, CHARACTER);
const runtimeDirectory = characterRuntimeDirectoryOf(directory);

if (!/^[\w\u4e00-\u9fa5.\- ]+$/.test(CHARACTER)) throw new Error(`角色名不合法：${CHARACTER}`);
if ((existsSync(directory) || existsSync(runtimeDirectory)) && !FORCE) {
  throw new Error(`角色目录或运行时目录已存在：${directory} / ${runtimeDirectory}（加 --force 覆盖）`);
}
if (existsSync(directory)) rmSync(directory, { recursive: true, force: true });
if (existsSync(runtimeDirectory)) rmSync(runtimeDirectory, { recursive: true, force: true });
mkdirSync(directory, { recursive: true });
mkdirSync(runtimeDirectory, { recursive: true });

const hash = (text) => createHash("sha1").update(text).digest("hex").slice(0, 12);
const pad = (prefix, length, fill = "·") => {
  const head = String(prefix);
  return head.length >= length ? head.slice(0, length) : head + fill.repeat(length - head.length);
};

// 每个块内容都按固定长度构造，和 requestDigest 里的 length 对齐；前缀尽量保留，便于深度分析展示。
const systemBase = pad("# 系统提示词\n你是归因复现角色。", 4000);
const systemExpanded = pad("# 系统提示词\n你是归因复现角色。\n（系统提示词已扩展）", 4100);
const historyBase = pad("# 历史\n基础历史记录。", 100000);
const historyExtended = pad(`${historyBase}\n【新增历史】第三轮之后追加的记录。`, 150000);
const historySlightlyLonger = pad(`${historyBase}\n【追加】少量新历史。`, 100500);
const temporaryTools = pad("# 临时工具\n（暂无）", 12);
const stateBlock = pad("# 状态\n归因复现演练进行中。", 465);
const currentBlock = pad("# 本次用户消息\n请继续归因复现演练。", 100);
const tailContent = (index) => pad(`# 工具续调 ${index + 1}\n继续`, 10);
const messagesOf = (system, history, tailCount) => {
  const messages = [
    { role: "system", content: system },
    { role: "user", content: history },
    { role: "user", content: temporaryTools },
    { role: "user", content: stateBlock },
    { role: "user", content: currentBlock },
  ];
  for (let index = 0; index < tailCount; index += 1) {
    messages.push({ role: "assistant", content: tailContent(index) });
  }
  return messages;
};
const digestOf = (system, history, tailCount) => {
  const segments = [
    { role: "system", length: system.length, hash: hash(system) },
    { role: "user", length: history.length, hash: hash(history) },
    { role: "user", length: temporaryTools.length, hash: hash(temporaryTools) },
    { role: "user", length: stateBlock.length, hash: hash(stateBlock) },
    { role: "user", length: currentBlock.length, hash: hash(currentBlock) },
  ];
  for (let index = 0; index < tailCount; index += 1) {
    const content = tailContent(index);
    segments.push({ role: "assistant", length: content.length, hash: hash(content) });
  }
  return segments;
};

const toolsA = [{
  type: "function",
  function: {
    name: "search",
    description: "搜索文档",
    parameters: { type: "object", properties: { query: { type: "string" } } },
  },
}];
const toolsB = [
  ...toolsA,
  {
    type: "function",
    function: {
      name: "new_tool",
      description: "新增的常驻工具（演练用）",
      parameters: { type: "object", properties: {} },
    },
  },
];

const definitions = [
  { id: "cold-start", at: "2026-12-17 09:00:00", input: 100000, cached: 0, system: systemBase, history: historyBase, tail: 1, provider: "deepseek", model: "deepseek-flash", toolsHash: "tools-a", tools: toolsA, step: "冷启动首轮" },
  { id: "tail-append", at: "2026-12-17 09:00:10", input: 110000, cached: 95000, system: systemBase, history: historyBase, tail: 2, provider: "deepseek", model: "deepseek-flash", toolsHash: "tools-a", tools: toolsA, step: "同一回合尾部追加" },
  { id: "history-append", at: "2026-12-17 09:01:00", input: 160000, cached: 120000, system: systemBase, history: historyExtended, tail: 2, provider: "deepseek", model: "deepseek-flash", toolsHash: "tools-a", tools: toolsA, step: "新回合追加历史" },
  { id: "system-prompt", at: "2026-12-17 09:02:00", input: 160000, cached: 2000, system: systemExpanded, history: historyExtended, tail: 2, provider: "deepseek", model: "deepseek-flash", toolsHash: "tools-a", tools: toolsA, step: "系统提示词变更" },
  { id: "archive", at: "2026-12-17 09:03:00", input: 110000, cached: 2000, system: systemExpanded, history: historyBase, tail: 2, provider: "deepseek", model: "deepseek-flash", toolsHash: "tools-a", tools: toolsA, step: "历史归档压缩" },
  { id: "cache-expired", at: "2026-12-17 10:10:00", input: 110000, cached: 0, system: systemExpanded, history: historyBase, tail: 2, provider: "deepseek", model: "deepseek-flash", toolsHash: "tools-a", tools: toolsA, step: "间隔超过一小时" },
  { id: "model-changed", at: "2026-12-17 10:11:00", input: 110000, cached: 1000, system: systemExpanded, history: historyBase, tail: 2, provider: "minimax", model: "MiniMax-M4", toolsHash: "tools-a", tools: toolsA, step: "切换主模型" },
  { id: "tools-changed", at: "2026-12-17 10:12:00", input: 110000, cached: 1000, system: systemExpanded, history: historyBase, tail: 2, provider: "minimax", model: "MiniMax-M4", toolsHash: "tools-b", tools: toolsB, step: "常驻工具末尾追加" },
  { id: "unknown", at: "2026-12-17 10:13:00", input: 110500, cached: 3000, system: systemExpanded, history: historySlightlyLonger, tail: 2, provider: "minimax", model: "MiniMax-M4", toolsHash: "tools-b", tools: toolsB, step: "无法解释的低命中" },
];

// 先用现有核心创建合法的角色目录/经验文档；再写入确定的调用事件与快照。
const application = await createApplication({
  characterDirectory: directory,
  policy: { triggerRounds: 2, levelThreshold: 2, compressionRatio: 0.33, maxLevel: 3 },
  ipu: createFakeIPU(["归因复现已就绪。"]),
  clock: createSteppingClock("2026-12-17 09:00:00"),
});
await application.experience.runRound({ userText: "开始归因复现演练。", assistantText: "已就绪。" });
application.experience.persist({
  systemPrompt: `你是${CHARACTER}，用于验证缓存低命中归因。`,
  userMessage: "请按演练脚本继续。",
});
await application.stop();

const events = definitions.map((def, index) => {
  const turnId = `${CHARACTER}-turn-${index + 1}`;
  const messages = messagesOf(def.system, def.history, def.tail);
  const snapshotDirectory = join(runtimeDirectory, "context-snapshots", turnId);
  mkdirSync(snapshotDirectory, { recursive: true });
  writeFileSync(
    join(snapshotDirectory, "round-1-request.json"),
    `${JSON.stringify({ round: 1, at: def.at, messages, tools: def.tools }, null, 2)}\n`,
    "utf8",
  );
  const markdown = [
    `# 归因复现上下文快照`,
    "",
    `- 阶段：${def.step}`,
    `- 时间：${def.at}`,
    `- 模型：${def.provider}/${def.model}`,
    "",
    ...messages.map((message) => `## ${message.role}\n\n${message.content}\n`),
  ].join("\n");
  writeFileSync(join(snapshotDirectory, "round-1.md"), markdown, "utf8");
  return {
    id: `${CHARACTER}-repro-${index + 1}`,
    character: CHARACTER,
    turnId,
    at: def.at,
    kind: "chat",
    provider: def.provider,
    model: def.model,
    inputTokens: def.input,
    cachedInputTokens: def.cached,
    outputTokens: 120,
    reasoningTokens: 0,
    inputIcp: def.input,
    cachedInputIcp: def.cached,
    reasoningIcp: 0,
    answerIcp: 120,
    totalIcp: def.input + 120,
    costUsd: 0.001 * (index + 1),
    latencyMs: 800,
    round: 1,
    contextDigest: { toolsHash: def.toolsHash, totalHash: hash(JSON.stringify(messages)) },
    requestDigest: digestOf(def.system, def.history, def.tail),
  };
});
writeFileSync(join(runtimeDirectory, "calls.jsonl"), `${events.map((event) => JSON.stringify(event)).join("\n")}\n`, "utf8");

// 给角色页一份与演练步骤对应的简短对话记录（不参与归因计算）。
const history = [];
definitions.forEach((def, index) => {
  history.push({ role: "user", content: `演练步骤 ${index + 1}：${def.step}` });
  history.push({ role: "assistant", content: `已触发：${def.step}。` });
});
writeFileSync(join(directory, "history.json"), `${JSON.stringify(history, null, 2)}\n`, "utf8");

// 自检：必须每种归因恰好一次。
const result = attributeCacheMisses(readFileSyncLines(join(runtimeDirectory, "calls.jsonl")), {});
const actual = Object.fromEntries(result.low.map((row) => [
  row.id.replace(`${CHARACTER}-repro-`, ""),
  row.label ?? (row.normal ? "normal" : "unknown"),
]));
const expected = {
  "1": "normal", "2": "tail-append", "3": "history-append", "4": "system-prompt",
  "5": "archive", "6": "cache-expired", "7": "model-changed", "8": "tools-changed", "9": "unknown",
};
const mismatches = Object.entries(expected).filter(([key, value]) => actual[key] !== value);

function readFileSyncLines(path) {
  return readFileSync(path, "utf8").trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

console.log(`角色目录：${directory}`);
console.log("归因自检：");
for (const [key, value] of Object.entries(expected)) {
  console.log(`  ${actual[key] === value ? "PASS" : "FAIL"} 步骤 ${key}：期望 ${value}，实际 ${actual[key]}`);
}
if (mismatches.length > 0) {
  console.error(`有 ${mismatches.length} 项不符合预期`);
  process.exitCode = 1;
} else {
  console.log("九种归因各一次，全部通过。启动本体后打开角色「" + CHARACTER + "」→ 用量即可查看。");
}
