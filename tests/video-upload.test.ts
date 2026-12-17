import assert from "node:assert/strict";
import { test } from "node:test";
import { createVideoResolver, needsUpload } from "../src/yinao/protocols/video-upload.ts";

interface Call {
  url: string;
  method: string;
}

function fakeFetch(options: {
  videoBytes?: Buffer;
  uploadId?: number | string;
  uploadStatus?: number;
  onCall?: (call: Call) => void;
}): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const bytes = options.videoBytes ?? Buffer.from("fake-video-bytes");
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const call = { url, method: init?.method ?? "GET" };
    calls.push(call);
    options.onCall?.(call);
    if (call.method === "POST") {
      const status = options.uploadStatus ?? 200;
      return new Response(
        status === 200
          ? JSON.stringify({ file: { file_id: options.uploadId ?? 42 } })
          : JSON.stringify({ error: "upload failed" }),
        { status, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(bytes, { status: 200, headers: { "content-type": "video/mp4" } });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

test("视频解析：本地 URL 先读文件再上传，第二次命中 URL 缓存", async () => {
  const { fetchImpl, calls } = fakeFetch({ uploadId: 42 });
  const resolve = createVideoResolver({
    baseUrl: "https://api.minimax.cn/v1",
    apiKey: "k",
    fetchImpl,
  });
  const local = "http://127.0.0.1:8090/api/library/abc";
  assert.equal(await resolve(local), "mm_file://42");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[1].url, "https://api.minimax.cn/v1/files/upload");
  assert.equal(await resolve(local), "mm_file://42");
  assert.equal(calls.length, 2, "未过期时不应重复上传");
});

test("视频解析：缓存过期后重传，避免平台 7 天删除后 404", async () => {
  let now = 1_000_000;
  const { fetchImpl, calls } = fakeFetch({ uploadId: 7 });
  const resolve = createVideoResolver({
    baseUrl: "https://api.minimax.cn/anthropic",
    apiKey: "k",
    fetchImpl,
    ttlMilliseconds: 1000,
    now: () => now,
  });
  const local = "http://localhost:8090/api/library/x";
  assert.equal(await resolve(local), "mm_file://7");
  assert.equal(calls.length, 2);
  now += 500;
  assert.equal(await resolve(local), "mm_file://7");
  assert.equal(calls.length, 2);
  now += 1000;
  assert.equal(await resolve(local), "mm_file://7");
  assert.equal(calls.length, 4);
});

test("视频解析：公网 URL 与 mm_file:// 直接透传，内联视频先上传", async () => {
  const { fetchImpl, calls } = fakeFetch({ uploadId: 9 });
  const resolve = createVideoResolver({ baseUrl: "https://api.minimax.cn/v1", apiKey: "k", fetchImpl });
  assert.equal(await resolve("https://cdn.example.com/a.mp4"), "https://cdn.example.com/a.mp4");
  assert.equal(await resolve("mm_file://9"), "mm_file://9");
  assert.equal(calls.length, 0);

  const dataUrl = `data:video/mp4;base64,${Buffer.from("abc").toString("base64")}`;
  assert.equal(await resolve(dataUrl), "mm_file://9");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
});

test("视频解析：上传失败时退回原地址，不假装成功", async () => {
  const { fetchImpl } = fakeFetch({ uploadStatus: 500 });
  const resolve = createVideoResolver({ baseUrl: "https://api.minimax.cn/v1", apiKey: "k", fetchImpl });
  const local = "http://127.0.0.1:8090/api/library/x";
  assert.equal(await resolve(local), local);
});

test("needsUpload：只认本机地址与内联视频", () => {
  assert.equal(needsUpload("http://127.0.0.1:8090/api/library/x"), true);
  assert.equal(needsUpload("http://localhost:8090/a.mp4"), true);
  assert.equal(needsUpload("data:video/mp4;base64,AAA"), true);
  assert.equal(needsUpload("https://cdn.example.com/a.mp4"), false);
  assert.equal(needsUpload("mm_file://1"), false);
  assert.equal(needsUpload("not a url"), false);
});
