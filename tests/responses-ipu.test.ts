import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyError } from "../src/common/errors.ts";
import type { IPUMessage } from "../src/ipu/ipu.ts";
import {
  createopenaiResponsesIPU,
  responsesEndpoint,
} from "../src/yinao/protocols/openai-responses.ts";

interface Captured {
  url: string;
  body: Record<string, unknown>;
}

function fakeFetch(handler: (captured: Captured) => Response): { fetchImpl: typeof fetch; captured: Captured[] } {
  const captured: Captured[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const record: Captured = { url: String(input), body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> };
    captured.push(record);
    return handler(record);
  }) as unknown as typeof fetch;
  return { fetchImpl, captured };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

const baseOptions = {
  baseUrl: "https://api.minimax.cn/v1",
  apiKey: "secret-key",
  model: "MiniMax-M4",
  thinkingMode: "effort" as const,
  reasoningEffort: "xhigh",
};

test("Responses 端点：带 /v1 与不带 /v1 都能拼对", () => {
  assert.equal(responsesEndpoint("https://api.minimax.cn/v1"), "https://api.minimax.cn/v1/responses");
  assert.equal(responsesEndpoint("https://api.minimax.cn"), "https://api.minimax.cn/v1/responses");
  assert.equal(responsesEndpoint("https://api.minimax.cn/v1/"), "https://api.minimax.cn/v1/responses");
});

test("Responses：本地 web_search 函数与 server web_search 重名时只保留函数工具", async () => {
  const { fetchImpl, captured } = fakeFetch(() =>
    jsonResponse({ output_text: "好的", output: [], usage: { input_tokens: 2, output_tokens: 1 } }),
  );
  const ipu = createopenaiResponsesIPU({ ...baseOptions, serverTools: ["web_search"], fetchImpl });
  await ipu.completeWithTools!({
    purpose: "chat",
    messages: [{ role: "user", content: "查一下" }],
    tools: [{ name: "web_search", description: "本地搜索", parameters: { type: "object", properties: {} } }],
  });
  const tools = captured[0].body.tools as Array<{ type: string; name?: string }>;
  assert.equal(tools.filter((tool) => tool.type === "web_search").length, 0, "不应重复声明服务端 web_search");
  assert.equal(tools.filter((tool) => tool.name === "web_search").length, 1);
});

test("Responses 适配器：system 变 instructions，reasoning.effort 与 max_output_tokens 下发", async () => {
  const { fetchImpl, captured } = fakeFetch(() =>
    jsonResponse({ output_text: "好的", output: [], usage: { input_tokens: 2, output_tokens: 1 } }),
  );
  const ipu = createopenaiResponsesIPU({ ...baseOptions, maxTokens: 512, fetchImpl });
  const reply = await ipu.complete({
    purpose: "chat",
    messages: [
      { role: "system", content: "块 0" },
      { role: "system", content: "块 1" },
      { role: "user", content: "你好" },
    ],
  });
  assert.equal(reply, "好的");
  assert.equal(captured[0].url, "https://api.minimax.cn/v1/responses");
  assert.equal(captured[0].body.instructions, "块 0\n\n块 1");
  assert.deepEqual(captured[0].body.reasoning, { effort: "xhigh" });
  assert.equal(captured[0].body.max_output_tokens, 512);
  const input = captured[0].body.input as Array<Record<string, unknown>>;
  assert.equal(input.length, 1);
  assert.equal(input[0].role, "user");
  assert.deepEqual(input[0].content, [{ type: "input_text", text: "你好" }]);
});

test("Responses 适配器：图片 detail、视频块、工具定义与历史条目", async () => {
  const { fetchImpl, captured } = fakeFetch(() =>
    jsonResponse({
      output: [
        { type: "reasoning", content: [{ type: "reasoning_text", text: "想一想" }] },
        { type: "message", content: [{ type: "output_text", text: "答案" }] },
        { type: "function_call", id: "fc_1", call_id: "call_1", name: "read_file", arguments: '{"path":"a.txt"}' },
      ],
      usage: {
        input_tokens: 20,
        output_tokens: 8,
        input_tokens_details: { cached_tokens: 6 },
        output_tokens_details: { reasoning_tokens: 3 },
      },
    }),
  );
  const ipu = createopenaiResponsesIPU({ ...baseOptions, fetchImpl });
  const messages: IPUMessage[] = [
    { role: "user", content: "看图", images: ["data:image/png;base64,QUJD"], imageDetail: "low", videos: ["mm_file://77"] },
    {
      role: "assistant",
      content: "",
      reasoningContent: "上一轮思考",
      toolCalls: [{ id: "call_0", name: "list_files", arguments: "{}" }],
    },
    { role: "tool", content: "结果", toolCallId: "call_0" },
  ];
  const result = await ipu.completeWithTools({
    purpose: "chat",
    messages,
    tools: [{ name: "read_file", description: "读文件", parameters: { type: "object" } }],
  });
  assert.equal(result.content, "答案");
  assert.equal(result.reasoning, "想一想");
  assert.deepEqual(result.toolCalls, [{ id: "call_1", name: "read_file", arguments: '{"path":"a.txt"}' }]);
  assert.equal(result.usage?.inputTokens, 20);
  assert.equal(result.usage?.cachedInputTokens, 6);
  assert.equal(result.usage?.reasoningTokens, 3);

  const input = captured[0].body.input as Array<Record<string, unknown>>;
  const userMessage = input.find((item) => item.role === "user")!;
  const parts = userMessage.content as Array<Record<string, unknown>>;
  const image = parts.find((part) => part.type === "input_image") as { image_url: { url: string; detail: string } };
  assert.equal(image.image_url.url, "data:image/png;base64,QUJD");
  assert.equal(image.image_url.detail, "low");
  const video = parts.find((part) => part.type === "input_video") as { video_url: { url: string } };
  assert.equal(video.video_url.url, "mm_file://77");
  assert.ok(input.some((item) => item.type === "reasoning"));
  assert.ok(input.some((item) => item.type === "function_call"));
  assert.ok(input.some((item) => item.type === "function_call_output"));
  const tools = captured[0].body.tools as Array<Record<string, unknown>>;
  assert.equal(tools[0].type, "function");
  assert.equal(tools[0].name, "read_file");
});

test("Responses 适配器：流式正文/思考/工具参数与完成用量", async () => {
  const sse = [
    'event: response.created\ndata: {"type":"response.created","response":{"id":"r1"}}\n\n',
    'event: response.reasoning_text.delta\ndata: {"type":"response.reasoning_text.delta","delta":"想"}\n\n',
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"你"}\n\n',
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"好"}\n\n',
    'event: response.output_item.added\ndata: {"type":"response.output_item.added","item":{"id":"fc_1","type":"function_call","call_id":"call_1","name":"read_file"}}\n\n',
    'event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","item_id":"fc_1","delta":"{\\"path\\":"}\n\n',
    'event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","item_id":"fc_1","delta":"\\"a.txt\\"}"}\n\n',
    'event: response.output_item.done\ndata: {"type":"response.output_item.done","item":{"id":"fc_1","type":"function_call","call_id":"call_1","name":"read_file","arguments":"{\\"path\\":\\"a.txt\\"}"}}\n\n',
    'event: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":10,"output_tokens":4,"input_tokens_details":{"cached_tokens":3},"output_tokens_details":{"reasoning_tokens":2}}}}\n\n',
  ].join("");
  const { fetchImpl, captured } = fakeFetch(
    () => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }),
  );
  const ipu = createopenaiResponsesIPU({ ...baseOptions, fetchImpl });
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
  assert.deepEqual(result.toolCalls, [{ id: "call_1", name: "read_file", arguments: '{"path":"a.txt"}' }]);
  assert.equal(result.usage?.inputTokens, 10);
  assert.equal(result.usage?.cachedInputTokens, 3);
  assert.equal(result.usage?.outputTokens, 4);
  assert.equal(result.usage?.reasoningTokens, 2);
});

test("Responses 适配器：额度 402 归为 quota，不重试、不回显 Key", async () => {
  let calls = 0;
  const { fetchImpl } = fakeFetch(() => {
    calls += 1;
    return jsonResponse({ error: { message: "insufficient_balance" } }, 402);
  });
  const ipu = createopenaiResponsesIPU({ ...baseOptions, fetchImpl });
  await assert.rejects(ipu.complete({ purpose: "chat", prompt: "hi" }), (error: Error) => {
    assert.equal(classifyError(error).code, "quota");
    assert.doesNotMatch(error.message, /secret-key/);
    return true;
  });
  assert.equal(calls, 1);
});

test("Responses 适配器：input_tokens 估算走计数端点", async () => {
  const { fetchImpl, captured } = fakeFetch(() => jsonResponse({ input_tokens: 17 }));
  const ipu = createopenaiResponsesIPU({ ...baseOptions, fetchImpl });
  const count = await ipu.countTokens!({
    purpose: "chat",
    messages: [
      { role: "system", content: "s" },
      { role: "user", content: "hi" },
    ],
  });
  assert.equal(count, 17);
  assert.match(captured[0].url, /\/v1\/responses\/input_tokens$/);
  assert.equal(captured[0].body.instructions, "s");
  assert.equal(captured[0].body.max_output_tokens, undefined);
});

test("Responses 适配器：声明 web_search 并解析检索词与引用", async () => {
  const { fetchImpl, captured } = fakeFetch(() =>
    jsonResponse({
      output: [
        { type: "web_search_call", id: "ws1", action: { type: "search", query: "上海天气" } },
        {
          type: "message",
          content: [
            {
              type: "output_text",
              text: "今天晴。",
              annotations: [{ type: "url_citation", title: "上海天气", url: "https://example.com/weather" }],
            },
          ],
        },
      ],
      usage: { input_tokens: 9, output_tokens: 3 },
    }),
  );
  const ipu = createopenaiResponsesIPU({ ...baseOptions, serverTools: ["web_search"], fetchImpl });
  const result = await ipu.completeWithTools({
    purpose: "chat",
    messages: [{ role: "user", content: "查天气" }],
    tools: [],
  });
  const tools = captured[0].body.tools as Array<Record<string, unknown>>;
  assert.deepEqual(tools, [{ type: "web_search" }]);
  assert.equal(result.content, "今天晴。");
  assert.deepEqual(result.serverSearches, [
    {
      query: "上海天气",
      results: [{ title: "上海天气", url: "https://example.com/weather" }],
    },
  ]);
});
