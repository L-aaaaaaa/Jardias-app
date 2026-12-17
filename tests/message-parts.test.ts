import assert from "node:assert/strict";
import { test } from "node:test";
import { partsOf, textOfParts } from "../src/ipu/parts.ts";
import type { IPUMessage } from "../src/ipu/ipu.ts";
import { createAnthropicIPU } from "../src/yinao/protocols/anthropic.ts";
import { createopenaiIPU } from "../src/yinao/protocols/openai-chat.ts";
import { createopenaiResponsesIPU } from "../src/yinao/protocols/openai-responses.ts";

function fakeFetch(handler: (url: string, init?: RequestInit) => Response): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => handler(String(input), init)) as unknown as typeof fetch;
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
}

function capturing(): { fetchImpl: typeof fetch; bodies: Array<Record<string, unknown>> } {
  const bodies: Array<Record<string, unknown>> = [];
  const fetchImpl = fakeFetch((_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    bodies.push(body);
    return jsonResponse({
      choices: [{ message: { content: "ok" } }],
      output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }],
      output_text: "ok",
      content: [{ type: "text", text: "ok" }],
      usage: { input_tokens: 1, output_tokens: 1, prompt_tokens: 1, completion_tokens: 1 },
    });
  });
  return { fetchImpl, bodies };
}

test("统一片段：旧字段能归一成 parts，text 拼回纯文本", () => {
  const legacy: IPUMessage = {
    role: "user",
    content: "看图",
    images: ["data:image/png;base64,AAA", "https://example.com/b.png"],
    videos: ["mm_file://7"],
    imageDetail: "low",
  };
  const parts = partsOf(legacy);
  assert.deepEqual(parts.map((part) => part.type), ["text", "image", "image", "video"]);
  assert.deepEqual(parts[1], { type: "image", url: "data:image/png;base64,AAA", detail: "low" });
  assert.equal(textOfParts(legacy), "看图");

  const explicit: IPUMessage = {
    role: "user",
    content: "被忽略",
    images: ["https://example.com/ignored.png"],
    parts: [
      { type: "text", text: "按片段来" },
      { type: "file", name: "报表.pdf", mime: "application/pdf" },
    ],
  };
  assert.deepEqual(partsOf(explicit).map((part) => part.type), ["text", "file"]);
  assert.equal(textOfParts(explicit), "按片段来");
});

test("openai Chat：parts 里的图片/视频/文件各走对应块", async () => {
  const { fetchImpl, bodies } = capturing();
  const ipu = createopenaiIPU({ baseUrl: "https://example.invalid/v1", apiKey: "k", model: "m", fetchImpl });
  await ipu.complete({
    purpose: "chat",
    messages: [
      {
        role: "user",
        content: "",
        parts: [
          { type: "text", text: "看图" },
          { type: "image", url: "https://example.com/a.png", detail: "low" },
          { type: "video", url: "https://example.com/a.mp4" },
          { type: "file", name: "a.pdf", mime: "application/pdf" },
        ],
      },
    ],
  });
  const content = bodies[0].messages as Array<{ content: Array<Record<string, unknown>> }>;
  const blocks = content[0].content;
  assert.equal(blocks[0].type, "text");
  assert.deepEqual(blocks[1], { type: "image_url", image_url: { url: "https://example.com/a.png", detail: "low" } });
  assert.deepEqual(blocks[2], { type: "video_url", video_url: { url: "https://example.com/a.mp4" } });
  assert.equal(blocks[3].type, "text");
  assert.match(String(blocks[3].text), /\[附件：a\.pdf\]/);
});

test("Anthropic：parts 里的图片/文件按内容块投影", async () => {
  const { fetchImpl, bodies } = capturing();
  const ipu = createAnthropicIPU({ baseUrl: "https://api.minimax.cn/anthropic", apiKey: "k", model: "m", fetchImpl });
  await ipu.complete({
    purpose: "chat",
    messages: [
      {
        role: "user",
        content: "",
        parts: [
          { type: "text", text: "看图" },
          { type: "image", url: "data:image/png;base64,QUJD" },
          { type: "file", mime: "application/pdf" },
        ],
      },
    ],
  });
  const messages = bodies[0].messages as Array<{ content: Array<Record<string, unknown>> }>;
  const blocks = messages[0].content;
  const image = blocks.find((block) => block.type === "image") as { source: { type: string; data: string } };
  assert.equal(image.source.type, "base64");
  assert.equal(image.source.data, "QUJD");
  const fileBlock = blocks.find((block) => block.type === "text" && String(block.text).includes("附件"));
  assert.match(String(fileBlock?.text), /\[附件：application\/pdf\]/);
});

test("Responses：parts 里的图片/视频/文件按 input 块投影", async () => {
  const { fetchImpl, bodies } = capturing();
  const ipu = createopenaiResponsesIPU({ baseUrl: "https://api.minimax.cn/v1", apiKey: "k", model: "m", fetchImpl });
  await ipu.complete({
    purpose: "chat",
    messages: [
      {
        role: "user",
        content: "",
        parts: [
          { type: "text", text: "看" },
          { type: "image", url: "https://example.com/a.png", detail: "high" },
          { type: "video", url: "mm_file://9" },
          { type: "file", name: "a.pdf" },
        ],
      },
    ],
  });
  const input = bodies[0].input as Array<{ content: Array<Record<string, unknown>> }>;
  const parts = input[0].content;
  assert.equal(parts[0].type, "input_text");
  assert.deepEqual(parts[1], { type: "input_image", image_url: { url: "https://example.com/a.png", detail: "high" } });
  assert.deepEqual(parts[2], { type: "input_video", video_url: { url: "mm_file://9" } });
  assert.match(String(parts[3].text), /\[附件：a\.pdf\]/);
});

test("媒体参数：maxLongSidePixel / 视频 detail 与 fps 三种协议都下发", async () => {
  const message: IPUMessage = {
    role: "user",
    content: "看",
    images: ["https://example.com/a.png"],
    videos: ["https://example.com/a.mp4"],
    imageDetail: "default",
    imageMaxLongSidePixel: 1024,
    videoDetail: "low",
    videoFps: 0.5,
  };
  const parts = partsOf(message);
  assert.deepEqual(parts[1], {
    type: "image",
    url: "https://example.com/a.png",
    detail: "default",
    maxLongSidePixel: 1024,
  });
  assert.deepEqual(parts[2], { type: "video", url: "https://example.com/a.mp4", detail: "low", fps: 0.5 });

  const chat = capturing();
  const chatIPU = createopenaiIPU({ baseUrl: "https://example.invalid/v1", apiKey: "k", model: "m", fetchImpl: chat.fetchImpl });
  await chatIPU.complete({ purpose: "chat", messages: [message] });
  const chatBlocks = (chat.bodies[0].messages as Array<{ content: Array<Record<string, unknown>> }>)[0].content;
  assert.deepEqual(chatBlocks[1], {
    type: "image_url",
    image_url: { url: "https://example.com/a.png", detail: "default", max_long_side_pixel: 1024 },
  });
  assert.deepEqual(chatBlocks[2], {
    type: "video_url",
    video_url: { url: "https://example.com/a.mp4", detail: "low", fps: 0.5 },
  });

  const anthropic = capturing();
  const anthropicIPU = createAnthropicIPU({ baseUrl: "https://api.minimax.cn/anthropic", apiKey: "k", model: "m", fetchImpl: anthropic.fetchImpl });
  await anthropicIPU.complete({ purpose: "chat", messages: [message] });
  const anthropicBlocks = (anthropic.bodies[0].messages as Array<{ content: Array<Record<string, unknown>> }>)[0].content;
  const imageBlock = anthropicBlocks.find((block) => block.type === "image") as { source: Record<string, unknown> };
  assert.equal(imageBlock.source.detail, "default");
  assert.equal(imageBlock.source.max_long_side_pixel, 1024);
  const videoBlock = anthropicBlocks.find((block) => block.type === "video") as { source: Record<string, unknown> };
  assert.equal(videoBlock.source.detail, "low");
  assert.equal(videoBlock.source.fps, 0.5);

  const responses = capturing();
  const responsesIPU = createopenaiResponsesIPU({ baseUrl: "https://api.minimax.cn/v1", apiKey: "k", model: "m", fetchImpl: responses.fetchImpl });
  await responsesIPU.complete({ purpose: "chat", messages: [message] });
  const inputParts = (responses.bodies[0].input as Array<{ content: Array<Record<string, unknown>> }>)[0].content;
  assert.deepEqual(inputParts[1], {
    type: "input_image",
    image_url: { url: "https://example.com/a.png", detail: "default", max_long_side_pixel: 1024 },
  });
  assert.deepEqual(inputParts[2], {
    type: "input_video",
    video_url: { url: "https://example.com/a.mp4", detail: "low", fps: 0.5 },
  });
});
