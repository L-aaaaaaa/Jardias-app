import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { classifyError } from "../src/common/errors.ts";
import { resolveIPUSelection, type IPUConfigFile } from "../src/config/ipu-config.ts";
import { createRuntimeTools } from "../src/tool/runtime-tools.ts";
import type { ToolContext } from "../src/tool/registry.ts";
import { createopenaiIPU } from "../src/yinao/protocols/openai-chat.ts";
import { createModelRegistry } from "../src/yinao/registry.ts";

const config = JSON.parse(
  readFileSync(new URL("../ipu_config.json", import.meta.url), "utf8"),
) as IPUConfigFile;

test("MiniMax 配置：Explore 三模型、五档 effort、能力档案与下线项", () => {
  const minimax = createModelRegistry(config).list("minimax");
  assert.deepEqual(
    minimax.slice(0, 3).map((profile) => profile.name),
    ["M4", "M3.1-flash", "M3"],
  );
  assert.ok(minimax.some((profile) => profile.name === "M4-anthropic"));
  assert.ok(minimax.some((profile) => profile.name === "M4-responses"));
  assert.equal(
    minimax.some((profile) => profile.model === "MiniMax-M2.7"),
    false,
    "已下线的 M2.7 不应留在配置里",
  );

  const m4 = minimax.find((profile) => profile.name === "M4")!;
  assert.deepEqual(m4.reasoningEfforts.map((effort) => effort.id), ["low", "medium", "high", "xhigh", "max"]);
  assert.equal(m4.reasoningEfforts.find((effort) => effort.default)?.id, "max");
  assert.equal(m4.limits.contextTokens, 1_000_000);
  assert.deepEqual(m4.limits.contextTokensOptions, [400000, 1_000_000]);
  assert.ok(m4.capabilities.input.includes("image"));
  assert.equal(m4.capabilities.thinking, "always", "M4 不能关闭思考");
  assert.equal(m4.capabilities.samplingFixed, true, "MiniMax 采样参数固定");
  assert.ok(createModelRegistry(config).labels(m4).includes("采样固定"));
  assert.equal(m4.capabilities.usage, "tokens+cache");
  assert.ok(m4.capabilities.protocols.includes("anthropic"));
  assert.ok(m4.capabilities.builtinTools.includes("web_search"));

  const m3 = minimax.find((profile) => profile.name === "M3")!;
  assert.equal(m3.capabilities.thinking, "toggle", "M3 可以关闭思考");
  assert.deepEqual(m3.limits.contextTokensOptions, undefined);
  assert.deepEqual(m3.reasoningEfforts, []);
});

test("MiniMax 配置：思考能否关闭由模型档案决定", () => {
  const environment = { MINIMAX_API_KEY: "test-key" };
  const m4 = resolveIPUSelection(config, { provider: "minimax", ipu: "M4" }, environment);
  assert.equal(m4.thinkingCanDisable, false);
  assert.equal(m4.thinkingMode, "effort");
  assert.equal(m4.protocol, "openai-chat");

  const m31 = resolveIPUSelection(config, { provider: "minimax", ipu: "M3.1-flash" }, environment);
  assert.equal(m31.thinkingCanDisable, false);

  const m3 = resolveIPUSelection(config, { provider: "minimax", ipu: "M3" }, environment);
  assert.equal(m3.thinkingCanDisable, true);
  assert.deepEqual(m4.serverTools, ["web_search"], "能力档案里的 builtinTools 要能传进适配器");

  const anthropic = resolveIPUSelection(config, { provider: "minimax", ipu: "M4-anthropic" }, environment);
  assert.equal(anthropic.protocol, "anthropic");
  assert.equal(anthropic.baseUrl, "https://api.minimax.cn/anthropic");

  const responses = resolveIPUSelection(config, { provider: "minimax", ipu: "M4-responses" }, environment);
  assert.equal(responses.protocol, "openai-responses");
  assert.equal(responses.baseUrl, "https://api.minimax.cn/v1");
});

async function captureBody(options: Parameters<typeof createopenaiIPU>[0]): Promise<Record<string, unknown>> {
  let body: Record<string, unknown> = {};
  const fake = (async (_url: string | URL | Request, init?: RequestInit) => {
    body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  const ipu = createopenaiIPU({ ...options, fetchImpl: fake });
  await ipu.complete({ purpose: "chat", prompt: "hi" });
  return body;
}

test("MiniMax 适配器：xhigh 会下发；不能关思考的模型不发 disabled", async () => {
  const blocked = await captureBody({
    baseUrl: "https://example.invalid/v1",
    apiKey: "k",
    model: "MiniMax-M4",
    thinkingMode: "effort",
    thinkingEnabled: false,
    thinkingCanDisable: false,
    reasoningEffort: "xhigh",
  });
  assert.equal(blocked.reasoning_effort, "xhigh");
  assert.equal(blocked.reasoning_split, true);
  assert.equal(blocked.thinking, undefined, "M4 传 thinking.disabled 会 400");

  const allowed = await captureBody({
    baseUrl: "https://example.invalid/v1",
    apiKey: "k",
    model: "MiniMax-M3",
    thinkingMode: "effort",
    thinkingEnabled: false,
    thinkingCanDisable: true,
    reasoningEffort: "low",
  });
  assert.deepEqual(allowed.thinking, { type: "disabled" });
});

test("MiniMax 适配器：effort 模式用 max_completion_tokens，其他协议仍用 max_tokens", async () => {
  const effortBody = await captureBody({
    baseUrl: "https://example.invalid/v1",
    apiKey: "k",
    model: "MiniMax-M4",
    thinkingMode: "effort",
    maxTokens: 1234,
  });
  assert.equal(effortBody.max_completion_tokens, 1234);
  assert.equal(effortBody.max_tokens, undefined);

  const legacyBody = await captureBody({
    baseUrl: "https://example.invalid/v1",
    apiKey: "k",
    model: "deepseek-chat",
    thinkingMode: "toggle",
    maxTokens: 1234,
  });
  assert.equal(legacyBody.max_tokens, 1234);
  assert.equal(legacyBody.max_completion_tokens, undefined);
});

test("错误分类：额度用尽与限流分开，额度不重试", () => {
  const exhausted = classifyError(new Error("ipu 调用失败（402）：insufficient_balance (1008)"));
  assert.equal(exhausted.code, "quota");
  assert.equal(exhausted.retryable, false);

  const limited = classifyError(new Error("ipu 调用失败（429）：触发 RPM 限流"));
  assert.equal(limited.code, "rate-limit");
  assert.equal(limited.retryable, true);

  const tpm = classifyError(new Error("触发 TPM 限流（1039）"));
  assert.equal(tpm.code, "rate-limit");
  assert.equal(tpm.retryable, true);
});

test("update_runtime：接受 xhigh，拒绝文档外的档位", async () => {
  const update = createRuntimeTools()[0];
  assert.ok(update);
  const runtime = {
    options: () => [{ provider: "minimax", ipu: "M4", model: "MiniMax-M4" }],
    current: () => ({ provider: "minimax", ipu: "M4" }),
    update: (patch: { reasoningEffort?: string }) => ({
      provider: "minimax",
      ipu: "M4",
      ...(patch.reasoningEffort ? { reasoningEffort: patch.reasoningEffort } : {}),
    }),
  };
  const context = { characterName: "test", runtime } as unknown as ToolContext;

  const accepted = await update.invoke(context, { reasoning_effort: "xhigh" });
  assert.equal(accepted.ok, true);
  assert.match(accepted.text, /xhigh/);

  const rejected = await update.invoke(context, { reasoning_effort: "none" });
  assert.equal(rejected.ok, false);
  assert.match(rejected.text, /xhigh/);

  const narrowRuntime = {
    ...runtime,
    current: () => ({ provider: "deepseek", ipu: "v4-flash", reasoningEfforts: ["low", "high"] }),
  };
  const narrowContext = { characterName: "test", runtime: narrowRuntime } as unknown as ToolContext;
  const unsupported = await update.invoke(narrowContext, { reasoning_effort: "medium" });
  assert.equal(unsupported.ok, false);
  assert.match(unsupported.text, /只支持 low \/ high/);
});
