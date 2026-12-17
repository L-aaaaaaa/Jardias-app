import assert from "node:assert/strict";
import { test } from "node:test";
import { createImageApi } from "../src/minimax/image.ts";
import { createVideoApi } from "../src/minimax/video.ts";
import { describeMinimaxFailure } from "../src/minimax/client.ts";

function fakeFetch(handler: (url: string, init?: RequestInit) => Response): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => handler(String(input), init)) as unknown as typeof fetch;
}

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

test("图片生成：请求体带模型/张数/比例，响应里嵌套 URL 能提取", async () => {
  let captured: Record<string, unknown> = {};
  const api = createImageApi({
    baseUrl: "https://example.invalid/v1",
    apiKey: "k",
    fetchImpl: fakeFetch((_url, init) => {
      captured = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return json({ data: { images: [{ url: "https://cdn.example.com/a.png" }, { url: "https://cdn.example.com/b.png" }] } });
    }),
  });
  const result = await api.generate({ prompt: "赛博猫", n: 2, aspectRatio: "16:9", area: "2K" });
  assert.equal(captured.model, "MiniMax-H3-Image");
  assert.equal(captured.prompt, "赛博猫");
  assert.equal(captured.n, 2);
  assert.equal(captured.aspect_ratio, "16:9");
  assert.equal(captured.area, "2K");
  assert.deepEqual(result.urls, ["https://cdn.example.com/a.png", "https://cdn.example.com/b.png"]);
});

test("图片编辑：参考图数量校验与请求体", async () => {
  let body: Record<string, unknown> = {};
  const api = createImageApi({
    baseUrl: "https://example.invalid/v1",
    apiKey: "k",
    fetchImpl: fakeFetch((_url, init) => {
      body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return json({ data: { images: [{ url: "https://cdn.example.com/out.png" }] } });
    }),
  });
  await api.edit({ prompt: "变蓝", referenceImages: ["data:image/png;base64,AAA"] });
  assert.deepEqual(body.images, [{ image_url: "data:image/png;base64,AAA" }]);
  await assert.rejects(api.edit({ prompt: "x", referenceImages: [] }), /至少需要 1 张/);
  await assert.rejects(
    api.edit({ prompt: "x", referenceImages: Array.from({ length: 17 }, () => "data:image/png;base64,AAA") }),
    /最多 16 张/,
  );
});

test("错误分类：402 额度尽、429/1039 限流都带可操作提示", () => {
  const quota = describeMinimaxFailure(402, { base_resp: { status_code: 1008, status_msg: "insufficient balance" } });
  assert.equal(quota.quotaExhausted, true);
  assert.match(quota.message, /额度用尽/);
  const limited = describeMinimaxFailure(429, { base_resp: { status_code: 1039 } });
  assert.equal(limited.rateLimited, true);
  assert.match(limited.message, /限流/);
});

test("视频：创建带 content/duration，查询解析状态与 URL", async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const api = createVideoApi({
    baseUrl: "https://example.invalid/v1",
    apiKey: "k",
    fetchImpl: fakeFetch((url, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      calls.push({ url, body });
      if (url.endsWith("/video_generation")) return json({ task_id: "task-9", status: "Queueing" });
      return json({ data: { task_id: "task-9", status: "Success", file_id: "file-1", download_url: "https://cdn.example.com/v.mp4" } });
    }),
  });
  const created = await api.create({ prompt: "海浪", duration: 6, resolution: "2K", generateAudio: true });
  assert.equal(created.taskId, "task-9");
  assert.equal(calls[0].body.model, "MiniMax-H3");
  assert.equal(calls[0].body.duration, 6);
  assert.deepEqual(calls[0].body.content, [{ type: "text", text: "海浪" }]);

  const task = await api.get("task-9");
  assert.equal(task.status, "success");
  assert.equal(task.fileId, "file-1");
  assert.deepEqual(task.urls, ["https://cdn.example.com/v.mp4"]);
  await assert.rejects(api.create({ prompt: "x", duration: 3 }), /4–15/);
});

test("提示词增强：H3-Image-Context-IR 与 H3-Context-IR 解析 revised_prompt", async () => {
  const paths: string[] = [];
  const fetchImpl = fakeFetch((url) => {
    paths.push(url.replace("https://example.invalid", ""));
    if (url.includes("h3_image_context_ir")) return json({ created: 1, data: [{ revised_prompt: "赛博猫，霓虹灯，电影感" }] });
    return json({ data: { revised_prompt: "海浪，慢镜头，黄昏" } });
  });
  const images = createImageApi({ baseUrl: "https://example.invalid/v1", apiKey: "k", fetchImpl });
  const enhanced = await images.enhancePrompt({ prompt: "赛博猫", area: "2K" });
  assert.equal(enhanced.revisedPrompt, "赛博猫，霓虹灯，电影感");
  const videos = createVideoApi({ baseUrl: "https://example.invalid/v1", apiKey: "k", fetchImpl });
  const videoEnhanced = await videos.enhancePrompt({ prompt: "海浪" });
  assert.equal(videoEnhanced.revisedPrompt, "海浪，慢镜头，黄昏");
  assert.ok(paths.includes("/v1/h3_image_context_ir"));
  assert.ok(paths.includes("/v2/h3_context_ir"));
});
