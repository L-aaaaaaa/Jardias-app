import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { applyBuiltinToolOverride } from "../src/config/builtin-overrides.ts";
import { loadIPUConfig, resolveIPUSelection } from "../src/config/ipu-config.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createopenaiIPU } from "../src/yinao/protocols/openai-chat.ts";

function fakeFetch(handler: (url: string, init?: RequestInit) => Response): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => handler(String(input), init)) as unknown as typeof fetch;
}

test("前缀续写与 FIM：请求打到 beta 端点，body 带 prefix/suffix", async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const ipu = createopenaiIPU({
    baseUrl: "https://api.deepseek.com",
    apiKey: "k",
    model: "deepseek-v4-flash",
    prefixCompletion: true,
    fim: true,
    fetchImpl: fakeFetch((url, init) => {
      calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
      if (url.endsWith("/beta/completions")) {
        return new Response(JSON.stringify({ choices: [{ text: "c = a + b", finish_reason: "stop" }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: " return a + b" }, finish_reason: "stop" }] }), { status: 200 });
    }),
  });
  const continued = await ipu.completePrefix!({
    purpose: "prefix",
    messages: [{ role: "user", content: "补全函数" }],
    prefix: "def add(a, b):\n    ",
  });
  assert.equal(continued, " return a + b");
  assert.equal(calls[0].url, "https://api.deepseek.com/beta/chat/completions");
  assert.equal(calls[0].body.prefix, undefined, "prefix 必须是 assistant 消息字段，不是请求顶层");
  const last = (calls[0].body.messages as Array<{ role: string; content: string; prefix?: boolean }>).at(-1);
  assert.equal(last?.role, "assistant");
  assert.equal(last?.content, "def add(a, b):\n    ");
  assert.equal(last?.prefix, true);

  const filled = await ipu.fim!({ purpose: "fim", prefix: "def add(a, b):\n    ", suffix: "\n    return c" });
  assert.equal(filled, "c = a + b");
  assert.equal(calls[1].url, "https://api.deepseek.com/beta/completions");
  assert.equal(calls[1].body.prompt, "def add(a, b):\n    ");
  assert.equal(calls[1].body.suffix, "\n    return c");
});

test("前缀续写/FIM：模型没声明能力时拒绝", async () => {
  const ipu = createopenaiIPU({
    baseUrl: "https://api.deepseek.com",
    apiKey: "k",
    model: "m",
    fetchImpl: fakeFetch(() => new Response("{}", { status: 200 })),
  });
  await assert.rejects(ipu.completePrefix!({ purpose: "prefix", messages: [], prefix: "x" }), /不支持前缀续写|未声明/);
  await assert.rejects(ipu.fim!({ purpose: "fim", prefix: "x" }), /不支持 FIM|未声明/);
});

test("配置：DeepSeek 模型声明 prefix/FIM；内置工具白名单可逐项关闭", () => {
  const config = loadIPUConfig("ipu_config.json");
  const resolved = resolveIPUSelection(config, { provider: "deepseek", ipu: "v4-flash" }, { DEEPSEEK_API_KEY: "k" });
  assert.equal(resolved.prefixCompletion, true);
  assert.equal(resolved.fim, true);

  const minimax = loadIPUConfig("ipu_config.json");
  applyBuiltinToolOverride(minimax, []);
  const none = minimax.providers.find((provider) => provider.name === "minimax")!;
  for (const entry of Object.values(none.ipus)) {
    if (typeof entry === "string") continue;
    assert.deepEqual(entry.capabilities?.builtinTools, []);
  }
  const again = loadIPUConfig("ipu_config.json");
  applyBuiltinToolOverride(again, ["web_search"]);
  const kept = again.providers.find((provider) => provider.name === "minimax")!;
  const m4 = kept.ipus.M4 as { capabilities: { builtinTools: string[] } };
  assert.deepEqual(m4.capabilities.builtinTools, ["web_search"]);
});

test("工具：prefix_complete / fim_complete 走当前模型", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-prefix-tool-"));
  const ipu: IPU = {
    ...createEchoIPU(),
    async completePrefix(request) {
      return `${request.prefix}return a + b`;
    },
    async fim(request) {
      return "c = a + b";
    },
  };
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-09 09:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const continued = await host.tools.invoke("甲", "prefix_complete", { prefix: "def add(a, b):\n    " });
  assert.equal(continued.ok, true);
  assert.match(continued.text, /return a \+ b/);
  const filled = await host.tools.invoke("甲", "fim_complete", { prefix: "def add(a, b):\n    ", suffix: "\n    return c" });
  assert.equal(filled.ok, true);
  assert.equal(filled.text, "c = a + b");
});
