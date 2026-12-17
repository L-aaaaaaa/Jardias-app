import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyError } from "../src/common/errors.ts";
import type { IPUMessage } from "../src/ipu/ipu.ts";
import { createAnthropicIPU } from "../src/yinao/protocols/anthropic.ts";

interface Captured {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function fakeFetch(
  handler: (captured: Captured) => Response,
): { fetchImpl: typeof fetch; captured: Captured[] } {
  const captured: Captured[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const record: Captured = {
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    };
    captured.push(record);
    return handler(record);
  }) as unknown as typeof fetch;
  return { fetchImpl, captured };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const baseOptions = {
  baseUrl: "https://api.minimax.cn/anthropic",
  apiKey: "secret-key",
  model: "MiniMax-M4",
  thinkingMode: "effort" as const,
  reasoningEffort: "xhigh",
};

test("Anthropic 适配器：system 提到顶层、连续 user 合并、图片转 base64 块", async () => {
  const { fetchImpl, captured } = fakeFetch(() =>
    jsonResponse({ content: [{ type: "text", text: "好的" }], usage: { input_tokens: 3, output_tokens: 2 } }),
  );
  const ipu = createAnthropicIPU({ ...baseOptions, fetchImpl });
  const messages: IPUMessage[] = [
    { role: "system", content: "块 0" },
    { role: "system", content: "块 1" },
    {
      role: "user",
      content: "看图",
      images: ["data:image/png;base64,QUJD"],
      imageDetail: "high",
    },
    { role: "user", content: "补充" },
  ];
  const reply = await ipu.complete({ purpose: "chat", messages });
  assert.equal(reply, "好的");
  assert.equal(captured.length, 1);
  assert.match(captured[0].url, /\/anthropic\/v1\/messages$/);
  assert.equal(captured[0].headers.authorization, "Bearer secret-key");
  assert.equal(captured[0].headers["anthropic-version"], "2023-06-01");
  assert.equal(captured[0].body.system, "块 0\n\n块 1");
  assert.equal(captured[0].body.max_tokens, 8192);
  assert.deepEqual(captured[0].body.output_config, { effort: "xhigh" });
  assert.deepEqual(captured[0].body.thinking, { type: "adaptive" });
  const sent = captured[0].body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
  assert.equal(sent.length, 1, "连续 user 消息应合并");
  assert.equal(sent[0].role, "user");
  const image = sent[0].content.find((block) => block.type === "image") as {
    source: { type: string; media_type: string; data: string };
  };
  assert.equal(image.source.type, "base64");
  assert.equal(image.source.media_type, "image/png");
  assert.equal(image.source.data, "QUJD");
});

test("Anthropic 适配器：思考块带 signature 回传，工具结果合并成一轮", async () => {
  const { fetchImpl, captured } = fakeFetch(() => jsonResponse({ content: [] }));
  const ipu = createAnthropicIPU({ ...baseOptions, fetchImpl });
  const messages: IPUMessage[] = [
    { role: "user", content: "查文件" },
    {
      role: "assistant",
      content: "",
      reasoningContent: "先想",
      thinkingSignature: "sig-9",
      toolCalls: [{ id: "tu_1", name: "read_file", arguments: '{"path":"a.txt"}' }],
    },
    { role: "tool", content: "内容 A", toolCallId: "tu_1" },
    { role: "tool", content: "内容 B", toolCallId: "tu_2" },
  ];
  await ipu.completeWithTools({
    purpose: "chat",
    messages,
    tools: [{ name: "read_file", description: "读文件", parameters: { type: "object" } }],
  });
  const sent = captured[0].body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
  const assistant = sent.find((message) => message.role === "assistant")!;
  const thinking = assistant.content.find((block) => block.type === "thinking") as {
    thinking: string;
    signature: string;
  };
  assert.equal(thinking.thinking, "先想");
  assert.equal(thinking.signature, "sig-9");
  const toolUse = assistant.content.find((block) => block.type === "tool_use") as { input: unknown };
  assert.deepEqual(toolUse.input, { path: "a.txt" });
  const toolResults = sent.filter((message) =>
    message.content.some((block) => block.type === "tool_result"),
  );
  assert.equal(toolResults.length, 1, "连续工具结果应合并成一轮 user");
  assert.equal(toolResults[0].content.length, 2);
  const tools = captured[0].body.tools as Array<Record<string, unknown>>;
  assert.equal(tools[0].name, "read_file");
  assert.deepEqual(captured[0].body.tool_choice, { type: "auto" });
});

test("Anthropic 适配器：解析 thinking / tool_use / 缓存用量", async () => {
  const { fetchImpl } = fakeFetch(() =>
    jsonResponse({
      content: [
        { type: "thinking", thinking: "想一下", signature: "sig-1" },
        { type: "text", text: "结果" },
        { type: "tool_use", id: "tu_1", name: "run_tests", input: { pattern: "a" } },
      ],
      usage: {
        input_tokens: 10,
        output_tokens: 4,
        cache_read_input_tokens: 5,
        output_tokens_details: { thinking_tokens: 2 },
      },
    }),
  );
  const ipu = createAnthropicIPU({ ...baseOptions, fetchImpl });
  const result = await ipu.completeWithTools({ purpose: "chat", messages: [{ role: "user", content: "hi" }], tools: [] });
  assert.equal(result.content, "结果");
  assert.equal(result.reasoning, "想一下");
  assert.equal(result.thinkingSignature, "sig-1");
  assert.deepEqual(result.toolCalls, [{ id: "tu_1", name: "run_tests", arguments: '{"pattern":"a"}' }]);
  assert.equal(result.usage?.inputTokens, 15);
  assert.equal(result.usage?.cachedInputTokens, 5);
  assert.equal(result.usage?.outputTokens, 4);
  assert.equal(result.usage?.reasoningTokens, 2);
});

test("Anthropic 适配器：流式事件拼出正文、思考、工具参数与用量", async () => {
  const sse = [
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10,"cache_read_input_tokens":5,"output_tokens":0}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"想"}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig-1"}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"你"}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"好"}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"tu_1","name":"read_file"}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":"}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"\\"a.txt\\"}"}}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":42,"output_tokens_details":{"thinking_tokens":7}}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
  const { fetchImpl, captured } = fakeFetch(
    () => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }),
  );
  const ipu = createAnthropicIPU({ ...baseOptions, fetchImpl });
  const deltas: string[] = [];
  const reasoning: string[] = [];
  const result = await ipu.streamTools!(
    { purpose: "chat", messages: [{ role: "user", content: "hi" }], tools: [] },
    (delta) => deltas.push(delta),
    (delta) => reasoning.push(delta),
  );
  assert.equal(captured[0].body.stream, true);
  assert.equal(result.content, "你好");
  assert.deepEqual(deltas, ["你", "好"]);
  assert.equal(result.reasoning, "想");
  assert.deepEqual(reasoning, ["想"]);
  assert.equal(result.thinkingSignature, "sig-1");
  assert.deepEqual(result.toolCalls, [{ id: "tu_1", name: "read_file", arguments: '{"path":"a.txt"}' }]);
  assert.equal(result.usage?.inputTokens, 15);
  assert.equal(result.usage?.outputTokens, 42);
  assert.equal(result.usage?.reasoningTokens, 7);
});

test("Anthropic 适配器：额度 402 报错并归为 quota，不重试", async () => {
  let calls = 0;
  const { fetchImpl } = fakeFetch(() => {
    calls += 1;
    return jsonResponse({ error: { message: "insufficient_balance" } }, 402);
  });
  const ipu = createAnthropicIPU({ ...baseOptions, fetchImpl });
  await assert.rejects(ipu.complete({ purpose: "chat", prompt: "hi" }), (error: Error) => {
    assert.match(error.message, /402/);
    assert.equal(classifyError(error).code, "quota");
    assert.doesNotMatch(error.message, /secret-key/);
    return true;
  });
  assert.equal(calls, 1);
});

test("Anthropic 适配器：count_tokens 走估算端点，不生成正文", async () => {
  const { fetchImpl, captured } = fakeFetch(() => jsonResponse({ input_tokens: 42 }));
  const ipu = createAnthropicIPU({ ...baseOptions, fetchImpl });
  const count = await ipu.countTokens!({
    purpose: "chat",
    messages: [
      { role: "system", content: "系统提示" },
      { role: "user", content: "你好" },
    ],
  });
  assert.equal(count, 42);
  assert.match(captured[0].url, /\/anthropic\/v1\/messages\/count_tokens$/);
  assert.equal(captured[0].body.system, "系统提示");
  assert.equal(captured[0].body.max_tokens, undefined, "估算请求不应带生成参数");
});

test("Anthropic 适配器：声明服务端 web_search 并解析检索结果", async () => {
  const { fetchImpl, captured } = fakeFetch(() =>
    jsonResponse({
      content: [
        { type: "server_tool_use", id: "s1", name: "web_search", input: { query: "上海天气" } },
        {
          type: "web_search_tool_result",
          tool_use_id: "s1",
          content: [
            { type: "web_search_result", title: "上海天气", url: "https://example.com/weather", content: "晴，25 度" },
          ],
        },
        { type: "text", text: "今天晴。" },
      ],
      usage: { input_tokens: 9, output_tokens: 3 },
    }),
  );
  const ipu = createAnthropicIPU({ ...baseOptions, serverTools: ["web_search"], fetchImpl });
  const result = await ipu.completeWithTools({
    purpose: "chat",
    messages: [{ role: "user", content: "查天气" }],
    tools: [],
  });
  const tools = captured[0].body.tools as Array<Record<string, unknown>>;
  assert.deepEqual(tools[0], { type: "web_search_20250305", name: "web_search" });
  assert.equal(result.content, "今天晴。");
  assert.deepEqual(result.serverSearches, [
    {
      query: "上海天气",
      results: [{ title: "上海天气", url: "https://example.com/weather", snippet: "晴，25 度" }],
    },
  ]);
});

test("Anthropic 适配器：pause_turn 自动带上 assistant 原始块续跑", async () => {
  let calls = 0;
  const { fetchImpl, captured } = fakeFetch(() => {
    calls += 1;
    if (calls === 1) {
      return jsonResponse({
        stop_reason: "pause_turn",
        content: [
          { type: "server_tool_use", id: "s1", name: "web_search", input: { query: "q1" } },
          {
            type: "web_search_tool_result",
            tool_use_id: "s1",
            content: [{ type: "web_search_result", title: "t", url: "https://example.com" }],
          },
        ],
      });
    }
    return jsonResponse({ stop_reason: "end_turn", content: [{ type: "text", text: "最终" }] });
  });
  const ipu = createAnthropicIPU({ ...baseOptions, serverTools: ["web_search"], fetchImpl });
  const result = await ipu.completeWithTools({
    purpose: "chat",
    messages: [{ role: "user", content: "查" }],
    tools: [],
  });
  assert.equal(calls, 2);
  assert.equal(result.content, "最终");
  assert.equal(result.serverSearches?.length, 1);
  const secondMessages = captured[1].body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
  const assistant = secondMessages[secondMessages.length - 1];
  assert.equal(assistant.role, "assistant");
  assert.ok(assistant.content.some((block) => block.type === "server_tool_use"));
});

test("Anthropic 适配器：流式 pause_turn 也能带原始块续跑", async () => {
  let calls = 0;
  const first = [
    'event: content_block_start\ndata: {"index":0,"content_block":{"type":"text","text":""}}\n\n',
    'event: content_block_delta\ndata: {"index":0,"delta":{"type":"text_delta","text":"我查一下"}}\n\n',
    'event: content_block_start\ndata: {"index":1,"content_block":{"type":"server_tool_use","id":"s1","name":"web_search"}}\n\n',
    'event: content_block_delta\ndata: {"index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"query\\":\\"q1\\"}"}}\n\n',
    'event: content_block_stop\ndata: {"index":1}\n\n',
    'event: content_block_start\ndata: {"index":2,"content_block":{"type":"web_search_tool_result","tool_use_id":"s1","content":[{"type":"web_search_result","title":"t","url":"https://example.com"}]}}\n\n',
    'event: message_delta\ndata: {"delta":{"stop_reason":"pause_turn"},"usage":{"output_tokens":5}}\n\n',
  ].join("");
  const second = [
    'event: content_block_start\ndata: {"index":0,"content_block":{"type":"text","text":""}}\n\n',
    'event: content_block_delta\ndata: {"index":0,"delta":{"type":"text_delta","text":"完成"}}\n\n',
    'event: message_delta\ndata: {"delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
  ].join("");
  const { fetchImpl, captured } = fakeFetch(() => {
    calls += 1;
    return new Response(calls === 1 ? first : second, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  });
  const ipu = createAnthropicIPU({ ...baseOptions, serverTools: ["web_search"], fetchImpl });
  const deltas: string[] = [];
  const result = await ipu.streamTools!(
    { purpose: "chat", messages: [{ role: "user", content: "查" }], tools: [] },
    (delta) => deltas.push(delta),
  );
  assert.equal(calls, 2);
  assert.equal(result.content, "我查一下完成");
  assert.deepEqual(deltas, ["我查一下", "完成"]);
  assert.equal(result.serverSearches?.length, 1);
  assert.equal(result.serverSearches?.[0].query, "q1");
  const secondMessages = captured[1].body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
  const assistant = secondMessages[secondMessages.length - 1];
  assert.ok(assistant.content.some((block) => block.type === "server_tool_use"));
  assert.ok(assistant.content.some((block) => block.type === "web_search_tool_result"));
});
