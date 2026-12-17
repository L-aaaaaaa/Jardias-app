import assert from "node:assert/strict";
import test from "node:test";
import { startKernel } from "../src/kernel/plugin.ts";
import { normalizeCapabilities, supports } from "../src/yinao/capabilities.ts";
import { createModelRegistry, legacyModelProfile } from "../src/yinao/registry.ts";
import { createYinao } from "../src/yinao/runtime.ts";
import { yinaoPlugin } from "../src/yinao/plugin.ts";
import { createProtocolIPU } from "../src/yinao/protocols/index.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import type { IPUConfigFile } from "../src/config/ipu-config.ts";

const fakeIPU: IPU = {
  async complete() {
    return "ok";
  },
};

const config: IPUConfigFile = {
  version: 1,
  providers: [
    {
      name: "p",
      api_key_env: "P_KEY",
      base_url: "https://example.invalid",
      ipus: {
        fast: {
          id: "fast-1",
          displayName: "Fast",
          caps: ["text", "tool_call"],
          aliases: ["f"],
          limits: { contextTokens: 1000 },
        },
        vision: { id: "vision-1", caps: ["text", "vision"] },
      },
    },
  ],
} as IPUConfigFile;

test("旧 caps 字符串能归一成结构化能力", () => {
  const caps = normalizeCapabilities(["text", "tool_call", "thinking", "vision"]);
  assert.deepEqual(caps.input, ["text", "image"]);
  assert.equal(caps.tools, "native");
  assert.equal(caps.thinking, "toggle");
  assert.equal(caps.usage, "estimated");
  const profile = legacyModelProfile("p", "vision", "vision-1");
  assert.equal(profile.capabilities.input.includes("image"), false, "未知模型默认 text-only");
});

test("注册表支持短名/模型 ID/别名，并按能力选择", () => {
  const registry = createModelRegistry(config);
  assert.equal(registry.get("p", "fast")?.model, "fast-1");
  assert.equal(registry.find("f")?.name, "fast");
  assert.equal(registry.find("vision-1")?.name, "vision");
  assert.equal(registry.select(["image"])?.name, "vision");
  assert.equal(registry.select(["image", "tools"])?.name, "vision", "tools=prompt 也算有工具能力");
  assert.equal(registry.select(["image", "thinking"]), undefined);
  const fast = registry.get("p", "fast")!;
  assert.equal(fast.limits.contextTokens, 1000);
  assert.equal(supports(fast, "tools"), true);
});

test("Yinao 运行时缓存实例并返回模型档案", () => {
  let created = 0;
  const runtime = createYinao({
    config,
    environment: {},
    fallback: fakeIPU,
    createIPU: () => {
      created += 1;
      return {
        ipu: fakeIPU,
        resolved: { provider: "p", ipu: "fast", model: "fast-1", baseUrl: "", apiKeyEnv: "P_KEY", apiKey: "" },
        reason: "test",
      };
    },
  });
  const first = runtime.resolve({ provider: "p", ipu: "fast" });
  const second = runtime.resolve({ provider: "p", ipu: "fast" });
  assert.equal(first.ipu, fakeIPU);
  assert.equal(first.profile.model, "fast-1");
  assert.equal(created, 1, "相同选择与参数应复用实例");
  const third = runtime.resolve({ provider: "p", ipu: "fast" }, { temperature: 0.2 });
  assert.equal(created, 2, "不同运行参数应重建实例");
  assert.equal(third.profile.name, "fast");
});

test("Yinao 可以作为内核插件提供 yinao 服务", async () => {
  const kernel = await startKernel([
    yinaoPlugin({ config, environment: {}, fallback: fakeIPU }),
  ]);
  assert.ok(kernel.services.get("yinao"));
  await kernel.stop();
  assert.equal(kernel.services.size, 0);
});

test("能力协商：缺视觉时同供应商回退，缺思考时明确报告 missing", () => {
  const runtime = createYinao({
    config,
    environment: {},
    fallback: fakeIPU,
    createIPU: (_config, selection) => ({
      ipu: fakeIPU,
      resolved: {
        provider: selection.provider,
        ipu: selection.ipu,
        model: selection.ipu === "vision" ? "vision-1" : "fast-1",
        baseUrl: "",
        apiKeyEnv: "P_KEY",
        apiKey: "",
        thinkingMode: "none",
        protocol: "openai-chat",
      },
      reason: "test",
    }),
  });
  const switched = runtime.negotiate({ provider: "p", ipu: "fast" }, ["image"]);
  assert.equal(switched.fallbackUsed, true);
  assert.equal(switched.resolution.profile.name, "vision");
  assert.deepEqual(switched.missing, []);

  const unsatisfied = runtime.negotiate({ provider: "p", ipu: "fast" }, ["image", "thinking"]);
  assert.equal(unsatisfied.fallbackUsed, false);
  assert.equal(unsatisfied.resolution.profile.name, "fast");
  assert.deepEqual(unsatisfied.missing, ["image", "thinking"]);
});

test("协议注册表：chat / responses / anthropic 都可创建，未知协议明确报错", () => {
  const options = { baseUrl: "https://example.invalid", apiKey: "test", model: "demo" };
  for (const protocol of ["openai-chat", "openai-responses", "anthropic"]) {
    const ipu = createProtocolIPU(protocol, options);
    assert.equal(typeof ipu.complete, "function", protocol);
    assert.equal(typeof ipu.completeWithTools, "function", protocol);
  }
  assert.throws(() => createProtocolIPU("unknown", options), /未知的协议/);
});
