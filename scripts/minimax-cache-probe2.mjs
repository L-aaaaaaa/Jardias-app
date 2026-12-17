/**
 * MiniMax 缓存探针 2：带 tools 时，改 system / 中间消息 / 最后消息，分别命中多少。
 * 目的：确认实际序列化顺序是否与文档一致（文档：系统提示词 → 工具定义 → 历史对话）。
 */

import { createopenaiIPU } from "../src/yinao/protocols/openai-chat.ts";

const apiKey = process.env.MINIMAX_API_KEY ?? "";
if (!apiKey) process.exit(1);

const ipu = createopenaiIPU({
  baseUrl: "https://api.minimax.cn/v1",
  apiKey,
  model: "MiniMax-M3.1-Flash",
});

const filler = "这是用于测试上下文缓存的固定段落，内容本身没有意义，只要求逐字重复。".repeat(50);
const system = `系统提示词：你是缓存测试助手。\n${filler}`;
const user1 = `第一段历史内容。\n${filler}`;
const user2 = `第二段历史内容。\n${filler}`;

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

async function call(label, messages) {
  const result = await ipu.completeWithTools({ purpose: "chat", messages, tools }, undefined);
  const usage = result.usage ?? {};
  console.log(JSON.stringify({ label, input: usage.inputTokens ?? 0, cached: usage.cachedInputTokens ?? 0 }));
  await sleep(1200);
}

const base = [
  { role: "system", content: system },
  { role: "user", content: user1 },
  { role: "user", content: user2 },
];

await call("T1-cold", base);
await call("T2-repeat", base);
await sleep(5000);
await call("T3-after-6s", base);

// 改最后一条：只应丢最后一条
await call("L1-last-new", [
  { role: "system", content: system },
  { role: "user", content: user1 },
  { role: "user", content: "第三段全新的用户消息。\n" + filler },
]);

// 改中间：应命中到 system 结束
await call("M1-middle-new", [
  { role: "system", content: system },
  { role: "user", content: "被替换的中间历史。\n" + filler },
  { role: "user", content: user2 },
]);

// 改 system：应命中 0 或固定前缀
await call("S1-system-new", [
  { role: "system", content: "换了一套系统提示词。\n" + filler },
  { role: "user", content: user1 },
  { role: "user", content: user2 },
]);

// 再确认原来的 base 还能命中
await call("T4-base-again", base);
