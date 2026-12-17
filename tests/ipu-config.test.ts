import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { IPUConfigFile } from "../src/config/ipu-config.ts";
import {
  createIPUFromConfig,
  describeIPUBundle,
  loadIPUConfig,
  resolveIPUSelection,
} from "../src/config/ipu-config.ts";

const sampleConfig: IPUConfigFile = {
  version: 1,
  providers: [
    {
      name: "deepseek",
      api_key_env: "DEEPSEEK_API_KEY",
      base_url: "https://api.deepseek.com",
      ipus: { "v4-flash": { id: "deepseek-v4-flash" }, "v4-pro": "deepseek-v4-pro" },
    },
    {
      name: "dashscope",
      api_key_env: "DASHSCOPE_API_KEY",
      base_url: "https://dashscope.example/v1",
      ipus: { "qwen-plus": { id: "qwen-plus" } },
    },
  ],
};

test("ipu 配置：默认取第一个供应商与第一个模型，模型可以写成字符串", () => {
  const resolved = resolveIPUSelection(sampleConfig, {}, { DEEPSEEK_API_KEY: "sk-test" });
  assert.equal(resolved.provider, "deepseek");
  assert.equal(resolved.ipu, "v4-flash");
  assert.equal(resolved.model, "deepseek-v4-flash");
  assert.equal(resolved.apiKey, "sk-test");

  const named = resolveIPUSelection(sampleConfig, { provider: "deepseek", ipu: "v4-pro" }, {});
  assert.equal(named.model, "deepseek-v4-pro");
});

test("ipu 配置：不存在的供应商 / 模型直接报错", () => {
  assert.throws(() => resolveIPUSelection(sampleConfig, { provider: "nope" }, {}), /没有这个供应商/);
  assert.throws(() => resolveIPUSelection(sampleConfig, { provider: "deepseek", ipu: "nope" }, {}), /没有 ipu/);
});

test("ipu 配置：没有密钥时退回回声，并说明缺哪个环境变量", () => {
  const bundle = createIPUFromConfig(sampleConfig, {}, {});
  assert.equal(bundle.ipu, null);
  assert.match(bundle.reason, /DEEPSEEK_API_KEY/);
  const described = describeIPUBundle(bundle);
  assert.equal(described.configured, false);
  assert.equal(described.apiKeyEnv, "DEEPSEEK_API_KEY");
  assert.doesNotMatch(JSON.stringify(described), /sk-test/);
});

test("ipu 配置：有密钥时按 base_url 与模型发请求，密钥走 Authorization", async () => {
  const requests: Array<{ url: string; authorization: string; body: { model?: string } }> = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    requests.push({
      url: request.url ?? "",
      authorization: String(request.headers.authorization ?? ""),
      body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { model?: string },
    });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: "好的" } }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const config = {
      version: 1,
      providers: [
        {
          name: "local",
          api_key_env: "LOCAL_API_KEY",
          base_url: `http://127.0.0.1:${port}/v1`,
          thinking_mode: "enable",
          ipus: { demo: { id: "demo-model" } },
        },
      ],
    };
    const bundle = createIPUFromConfig(config, {}, { LOCAL_API_KEY: "secret-abc" });
    assert.ok(bundle.ipu);
    const reply = await bundle.ipu!.complete({ purpose: "chat", messages: [{ role: "user", content: "你好" }] });
    assert.equal(reply, "好的");
    assert.equal(requests[0].url, "/v1/chat/completions");
    assert.equal(requests[0].authorization, "Bearer secret-abc");
    assert.equal(requests[0].body.model, "demo-model");
    assert.equal((requests[0].body as { enable_thinking?: boolean }).enable_thinking, true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("ipu 配置：文件不存在或没有 providers 都报错", () => {
  const directory = mkdtempSync(join(tmpdir(), "jardias3-ipu-"));
  assert.throws(() => loadIPUConfig(join(directory, "nope.json")), /找不到 ipu 配置/);
  const emptyConfig = join(directory, "empty.json");
  writeFileSync(emptyConfig, JSON.stringify({ version: 1, providers: [] }), "utf8");
  assert.throws(() => loadIPUConfig(emptyConfig), /没有 providers/);
});

test("实际配置：MiniMax M4 使用 effort 思考模式与 1M 上下文", () => {
  const config = loadIPUConfig("ipu_config.json");
  const resolved = resolveIPUSelection(config, { provider: "minimax", ipu: "M4" }, {});
  assert.equal(resolved.model, "MiniMax-M4");
  assert.equal(resolved.thinkingMode, "effort");
  assert.equal(resolved.baseUrl, "https://api.minimax.cn/v1");
});
