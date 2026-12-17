/**
 * MiniMax Prompt 缓存行为探针（受控请求）。
 *
 * 官方文档：前缀匹配，顺序「系统提示词 → 工具定义 → 历史对话」，自动缓存、无需改接口。
 * 这个脚本验证：同请求、追加消息、改中间块、改最后一条、带 tools 时分别命中多少。
 *
 * 用法：node scripts/minimax-cache-probe.mjs
 */

import { createopenaiIPU } from "../src/yinao/protocols/openai-chat.ts";

const apiKey = process.env.MINIMAX_API_KEY ?? "";
if (!apiKey) {
  console.error("缺少 MINIMAX_API_KEY");
  process.exit(1);
}

const ipu = createopenaiIPU({
  baseUrl: "https://api.minimax.cn/v1",
  apiKey,
  model: "MiniMax-M3.1-Flash",
});

const longText = (label, repeat) => `${label}\n\n` + "这是用于测试上下文缓存的固定段落，内容本身没有意义，只要求逐字重复。".repeat(repeat);

const system = longText("系统提示词：你是缓存测试助手。", 60);
const user1 = longText("第一段历史内容。", 60);
const user2 = longText("第二段历史内容。", 60);

const tools = [
  {
    name: "echo",
    description: "回显一段文本",
    parameters: {
      type: "object",
      properties: { text: { type: "string", description: "要回显的文本" } },
      required: ["text"],
      additionalProperties: false,
    },
  },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(label, messages, toolList = []) {
  const result = await ipu.completeWithTools({ purpose: "chat", messages, tools: toolList }, undefined);
  const usage = result.usage ?? {};
  console.log(JSON.stringify({
    label,
    input: usage.inputTokens ?? 0,
    cached: usage.cachedInputTokens ?? 0,
  }));
  await sleep(1500);
}

const base = [
  { role: "system", content: system },
  { role: "user", content: user1 },
];

// A: 冷启动 + 完全重复
await call("A-cold", base);
await call("A-repeat", base);

// B: 追加消息（模拟同一轮的工具续调 / 多轮追加）
await call("B-append", [...base, { role: "assistant", content: "好的。" }, { role: "user", content: user2 }]);

// C: 改最后一条用户消息（模拟新的一轮）
await call("C-last-changed", [
  { role: "system", content: system },
  { role: "user", content: user1 },
  { role: "assistant", content: "好的。" },
  { role: "user", content: user2 + "\n再补充一句。" },
]);

// D: 改中间块（模拟块 2 状态变化）
await call("D-middle-changed", [
  { role: "system", content: system },
  { role: "user", content: user1 + "\n（历史里多了一行）" },
]);

// E: 带 tools 的重复
await call("E-tools-cold", base, tools);
await call("E-tools-repeat", base, tools);
await call("F-tools-append", [...base, { role: "assistant", content: "好的。" }, { role: "user", content: user2 }], tools);

// G: 改 tools（模拟加载工具）
const tools2 = [
  ...tools,
  {
    name: "ping",
    description: "ping",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
];
await call("G-tools-changed", base, tools2);

// H: 等 70 秒后再重复，看短期 TTL
console.log("waiting 70s...");
await sleep(70_000);
await call("H-after-70s", base, tools2);
