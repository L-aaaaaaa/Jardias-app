import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { compareModels, modelsEndpoint, probeModels } from "../src/server/model-probe.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { startViewerServer } from "../src/server/server.ts";

test("模型目录：端点拼接与配置比对", () => {
  assert.equal(modelsEndpoint("https://api.minimax.cn/v1"), "https://api.minimax.cn/v1/models");
  assert.equal(modelsEndpoint("https://api.minimax.cn"), "https://api.minimax.cn/v1/models");
  const comparison = compareModels(
    ["MiniMax-M4", "MiniMax-M3.1-Flash", "MiniMax-M2.7", "MiniMax-M4"],
    ["MiniMax-M4", "MiniMax-M3", "MiniMax-M3.1-Flash"],
  );
  assert.deepEqual(comparison.models, ["MiniMax-M2.7", "MiniMax-M3.1-Flash", "MiniMax-M4"]);
  assert.deepEqual(comparison.missing, ["MiniMax-M3"]);
  assert.deepEqual(comparison.extra, ["MiniMax-M2.7"]);
});

test("模型目录：按订阅 Key 请求并解析 id", async () => {
  let captured: { url: string; authorization: string } | undefined;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    captured = {
      url: String(input),
      authorization: String((init?.headers as Record<string, string> | undefined)?.authorization ?? ""),
    };
    return new Response(JSON.stringify({ data: [{ id: "MiniMax-M4" }, { id: "MiniMax-M3" }, { nope: true }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  const models = await probeModels({ baseUrl: "https://api.minimax.cn/v1", apiKey: "sk-test", fetchImpl });
  assert.deepEqual(models, ["MiniMax-M4", "MiniMax-M3"]);
  assert.equal(captured?.url, "https://api.minimax.cn/v1/models");
  assert.equal(captured?.authorization, "Bearer sk-test");
});

test("模型目录：非 200 与空目录都明确报错", async () => {
  const failing = (async () => new Response("bad key", { status: 401 })) as unknown as typeof fetch;
  await assert.rejects(
    probeModels({ baseUrl: "https://api.minimax.cn/v1", apiKey: "k", fetchImpl: failing }),
    /401/,
  );
  const empty = (async () =>
    new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
  await assert.rejects(probeModels({ baseUrl: "https://api.minimax.cn/v1", apiKey: "k", fetchImpl: empty }), /为空/);
});

test("模型目录接口：注入探测时返回比对，未注入时 503", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-models-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 12:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  const server = await startViewerServer({
    reader: host.reader,
    port: 0,
    modelsProbe: () => compareModels(["MiniMax-M4"], ["MiniMax-M4", "MiniMax-M3"]),
  });
  try {
    const payload = await (await fetch(`${server.url}/api/models`)).json();
    assert.equal(payload.probe.models[0], "MiniMax-M4");
    assert.deepEqual(payload.probe.missing, ["MiniMax-M3"]);
  } finally {
    await server.close();
  }

  const bare = await startViewerServer({ reader: host.reader, port: 0 });
  try {
    const response = await fetch(`${bare.url}/api/models`);
    assert.equal(response.status, 503);
  } finally {
    await bare.close();
  }
});
