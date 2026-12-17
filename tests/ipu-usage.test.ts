import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createopenaiIPU } from "../src/yinao/protocols/openai-chat.ts";
import { readCompletionStream } from "../src/weaver/stream-normalize.ts";
import { usageFromTokens } from "../src/experience/usage-store.ts";

test("非流式工具调用会解析真实 usage 与缓存命中", async () => {
  const server = createServer(async (request, response) => {
    for await (const _ of request) {
      // drain
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({
      choices: [{ message: { content: "好的" } }],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 20,
        total_tokens: 120,
        prompt_cache_hit_tokens: 30,
        completion_tokens_details: { reasoning_tokens: 5 },
      },
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const ipu = createopenaiIPU({
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "test",
      model: "demo",
    });
    const result = await ipu.completeWithTools!({
      purpose: "chat",
      messages: [{ role: "user", content: "你好" }],
      tools: [],
    });
    assert.equal(result.content, "好的");
    assert.deepEqual(result.usage, {
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      cachedInputTokens: 30,
      reasoningTokens: 5,
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("流式 usage chunk 不会丢掉，也不会被当成正文", async () => {
  const encoder = new TextEncoder();
  const chunks = [
    'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"好"}}]}\n\n',
    'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":4,"total_tokens":16}}\n\n',
    "data: [DONE]\n\n",
  ];
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  const deltas: string[] = [];
  const assembled = await readCompletionStream(stream, (delta) => deltas.push(delta));
  assert.equal(assembled.content, "你好");
  assert.deepEqual(deltas, ["你", "好"]);
  assert.deepEqual(assembled.usage, { inputTokens: 12, outputTokens: 4, totalTokens: 16 });
});

test("真实 token 能换算成智点，并保留缓存命中", () => {
  const usage = usageFromTokens(
    { inputTokens: 100, outputTokens: 20, cachedInputTokens: 30, reasoningTokens: 5 },
    "思考",
    "回答",
  );
  assert.equal(usage.inputIcp, 100);
  assert.equal(usage.reasoningIcp, 5);
  assert.equal(usage.answerIcp, 15);
  assert.equal(usage.totalIcp, 120);
  assert.equal(usage.cachedInputIcp, 30);
});

test("有模型价格时按缓存单价和输出单价折算", () => {
  const usage = usageFromTokens(
    { inputTokens: 100, outputTokens: 20, cachedInputTokens: 30, reasoningTokens: 5 },
    "",
    "",
    { inputPerMillion: 0.15, cachedInputPerMillion: 0.003, outputPerMillion: 0.6 },
  );
  assert.equal(usage.inputIcp, 71); // 70 uncached + 30*0.02
  assert.equal(usage.reasoningIcp, 20); // 5 * 4
  assert.equal(usage.answerIcp, 60); // (20-5) * 4
  assert.equal(usage.totalIcp, 151); // 71 + 80
  assert.equal(usage.cachedInputIcp, 1);
});

test("MiniMax effort 模式：发 reasoning_effort/reasoning_split，强制思考不发送 disabled", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: "好" } }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const ipu = createopenaiIPU({
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "test",
      model: "MiniMax-M4",
      thinkingMode: "effort",
      thinkingEnabled: false,
      reasoningEffort: "high",
    });
    await ipu.complete({ purpose: "chat", messages: [{ role: "user", content: "hi" }] });
    assert.equal(requests[0].reasoning_effort, "high");
    assert.equal(requests[0].reasoning_split, true);
    assert.equal(requests[0].thinking, undefined);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("openai 兼容请求：用户 images 变成 image_url content parts", async () => {
  let captured: Record<string, unknown> | null = null;
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    captured = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: "看到图了" } }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const ipu = createopenaiIPU({ baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "test", model: "vision" });
    await ipu.complete({
      purpose: "chat",
      messages: [{
        role: "user",
        content: "这是什么",
        images: ["data:image/png;base64,AAAA"],
      }],
    });
    const messages = captured?.messages as Array<{ content: unknown }>;
    assert.ok(Array.isArray(messages[0].content));
    assert.equal((messages[0].content as Array<{ type: string }>)[1].type, "image_url");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("openai 兼容请求：图片 detail 与视频 video_url 都进入 content parts", async () => {
  let captured: Record<string, unknown> | null = null;
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    captured = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: "看到了" } }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const ipu = createopenaiIPU({ baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "test", model: "MiniMax-M4" });
    await ipu.complete({
      purpose: "chat",
      messages: [{
        role: "user",
        content: "看图和视频",
        images: ["data:image/png;base64,AAAA"],
        imageDetail: "low",
        videos: ["https://example.com/demo.mp4"],
      }],
    });
    const messages = captured?.messages as Array<{ content: Array<{ type: string; image_url?: { detail?: string }; video_url?: { url?: string } }> }>;
    const parts = messages[0].content;
    assert.equal(parts.find((part) => part.type === "image_url")?.image_url?.detail, "low");
    assert.equal(parts.find((part) => part.type === "video_url")?.video_url?.url, "https://example.com/demo.mp4");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("MiniMax 视频：先上传 Files API，再以 mm_file:// 引用", async () => {
  let chatBody: Record<string, unknown> | null = null;
  const requests: string[] = [];
  const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
    requests.push(url);
    if (url.endsWith("/v1/files/upload")) {
      return new Response(JSON.stringify({ file: { file_id: 12345 }, base_resp: { status_code: 0 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    chatBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ choices: [{ message: { content: "看到视频" } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const ipu = createopenaiIPU({
    baseUrl: "https://api.minimax.cn/v1",
    apiKey: "test-key",
    model: "MiniMax-M4",
    fetchImpl: fakeFetch as typeof fetch,
  });
  await ipu.complete({
    purpose: "chat",
    messages: [{ role: "user", content: "看视频", videos: ["data:video/mp4;base64,AAAA"] }],
  });
  assert.ok(requests.some((url) => url.endsWith("/v1/files/upload")));
  const messages = chatBody?.messages as Array<{ content: Array<{ type: string; video_url?: { url?: string } }> }>;
  assert.equal(messages[0].content.find((part) => part.type === "video_url")?.video_url?.url, "mm_file://12345");
});
