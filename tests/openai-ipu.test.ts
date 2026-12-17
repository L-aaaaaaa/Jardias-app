import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { test } from "node:test";
import type { IPUMessage } from "../src/ipu/ipu.ts";
import { createopenaiIPU } from "../src/ipu/openai-ipu.ts";

interface RecordedRequest {
  url: string;
  authorization: string;
  body: { model?: string; messages?: IPUMessage[]; stream?: boolean };
}

async function startMockServer(handler: (recorded: RecordedRequest) => { status: number; payload: unknown }): Promise<{
  server: Server;
  port: number;
  requests: RecordedRequest[];
}> {
  const requests: RecordedRequest[] = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const recorded: RecordedRequest = {
        url: request.url ?? "",
        authorization: String(request.headers.authorization ?? ""),
        body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as RecordedRequest["body"],
      };
      requests.push(recorded);
      const result = handler(recorded);
      response.writeHead(result.status, { "content-type": "application/json" });
      response.end(JSON.stringify(result.payload));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (typeof address === "object" && address && address.port > 0) {
      return { server, port: address.port, requests };
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  throw new Error("mock server 启动失败：没有拿到有效端口");
}

const sampleMessages: IPUMessage[] = [
  { role: "system", content: "你是测试员" },
  { role: "user", content: "# 历史\n\n（暂无）" },
  { role: "user", content: "你好" },
];

test("openai 兼容 ipu：按块结构发消息，带上模型与鉴权头", async () => {
  const mock = await startMockServer(() => ({ status: 200, payload: { choices: [{ message: { content: "好的" } }] } }));
  try {
    const ipu = createopenaiIPU({
      baseUrl: `http://127.0.0.1:${mock.port}/v1`,
      apiKey: "test-key",
      model: "test-model",
      temperature: 0.2,
    });
    const reply = await ipu.complete({ purpose: "chat", messages: sampleMessages });
    assert.equal(reply, "好的");
    assert.equal(mock.requests.length, 1);
    assert.equal(mock.requests[0].url, "/v1/chat/completions");
    assert.equal(mock.requests[0].authorization, "Bearer test-key");
    assert.equal(mock.requests[0].body.model, "test-model");
    assert.equal(mock.requests[0].body.messages?.length, 3);
    assert.equal(mock.requests[0].body.stream, false);
  } finally {
    await new Promise<void>((resolve) => mock.server.close(() => resolve()));
  }
});

test("openai 兼容 ipu：单段 prompt 会被包成一条 user 消息", async () => {
  const mock = await startMockServer(() => ({ status: 200, payload: { choices: [{ message: { content: "摘要。" } }] } }));
  try {
    const ipu = createopenaiIPU({ baseUrl: `http://127.0.0.1:${mock.port}/v1`, apiKey: "k", model: "m" });
    const reply = await ipu.complete({ purpose: "distill_history", prompt: "把这段压短" });
    assert.equal(reply, "摘要。");
    assert.deepEqual(mock.requests[0].body.messages, [{ role: "user", content: "把这段压短" }]);
  } finally {
    await new Promise<void>((resolve) => mock.server.close(() => resolve()));
  }
});

test("openai 兼容 ipu：错误状态与空内容都直接报错，错误信息不回显 key", async () => {
  const mock = await startMockServer((recorded) => {
    if (recorded.url.includes("empty")) return { status: 200, payload: { choices: [{ message: { content: "  " } }] } };
    return { status: 500, payload: { error: "boom" } };
  });
  try {
    const failing = createopenaiIPU({ baseUrl: `http://127.0.0.1:${mock.port}/v1`, apiKey: "secret-key", model: "m" });
    await assert.rejects(failing.complete({ purpose: "chat", messages: sampleMessages }), (error: Error) => {
      assert.match(error.message, /ipu 调用失败（500）/);
      assert.doesNotMatch(error.message, /secret-key/);
      return true;
    });
    const empty = createopenaiIPU({
      baseUrl: `http://127.0.0.1:${mock.port}/v1/empty`,
      apiKey: "k",
      model: "m",
    });
    await assert.rejects(empty.complete({ purpose: "chat", messages: sampleMessages }), /空内容/);
  } finally {
    await new Promise<void>((resolve) => mock.server.close(() => resolve()));
  }
});

test("openai 兼容 ipu：连接卡住时按超时报错，不会永久挂起", async () => {
  const server = createServer(() => {
    // 故意不回应
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const ipu = createopenaiIPU({
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "k",
      model: "m",
      timeoutMilliseconds: 120,
    });
    await assert.rejects(ipu.complete({ purpose: "chat", prompt: "你好" }), /ipu 请求超时/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("openai 兼容 ipu：5xx 会重试，401 不重试", async () => {
  const calls: string[] = [];
  const flaky = (async () => {
    calls.push("call");
    if (calls.length === 1) return new Response("boom", { status: 503 });
    return new Response(JSON.stringify({ choices: [{ message: { content: "好了" } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  const ipu = createopenaiIPU({ baseUrl: "https://example.invalid/v1", apiKey: "k", model: "m", fetchImpl: flaky });
  const text = await ipu.complete({ purpose: "chat", prompt: "你好" });
  assert.equal(text, "好了");
  assert.equal(calls.length, 2);

  let unauthorizedCalls = 0;
  const unauthorized = (async () => {
    unauthorizedCalls += 1;
    return new Response("unauthorized", { status: 401 });
  }) as unknown as typeof fetch;
  const badIPU = createopenaiIPU({ baseUrl: "https://example.invalid/v1", apiKey: "k", model: "m", fetchImpl: unauthorized });
  await assert.rejects(badIPU.complete({ purpose: "chat", prompt: "你好" }), /401/);
  assert.equal(unauthorizedCalls, 1);
});

test("思考模型：带工具调用的 assistant 消息会把 reasoning_content 原样回传", async () => {
  const mock = await startMockServer(() => ({
    status: 200,
    payload: { choices: [{ message: { content: "好", reasoning_content: "想一想", tool_calls: null } }] },
  }));
  try {
    const ipu = createopenaiIPU({
      baseUrl: `http://127.0.0.1:${mock.port}/v1`,
      apiKey: "k",
      model: "m",
    });
    await ipu.complete({
      purpose: "chat",
      messages: [
        { role: "user", content: "查一下" },
        {
          role: "assistant",
          content: "",
          reasoningContent: "我先想想",
          toolCalls: [{ id: "call_1", name: "read_file", arguments: "{}" }],
        },
        { role: "tool", content: "结果", toolCallId: "call_1" },
      ],
    });
    const sent = mock.requests[0].body.messages as unknown as Array<Record<string, unknown>>;
    const assistant = sent.find((message) => message.role === "assistant");
    assert.equal(assistant?.reasoning_content, "我先想想");
  } finally {
    await new Promise((resolve) => mock.server.close(resolve));
  }
});

