import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import type { IPUConfigFile } from "../src/config/ipu-config.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";
import { createDynamicIPU } from "../src/ipu/dynamic-ipu.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import type { IPUToolRequest } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createLooseFrame } from "../src/experience/context-frame.ts";
import { runToolLoop } from "../src/weaver/tool-loop.ts";
import { characterRuntimePathOf } from "../src/character/character-paths.ts";

const config: IPUConfigFile = {
  version: 1,
  providers: [
    {
      name: "deepseek",
      api_key_env: "DEEPSEEK_API_KEY",
      base_url: "https://api.deepseek.com",
      ipus: {
        "v4-flash": { id: "deepseek-v4-flash", caps: ["text", "tool_call"] },
        "v4-pro": { id: "deepseek-v4-pro", caps: ["text", "thinking"] },
      },
    },
    {
      name: "other",
      api_key_env: "OTHER_API_KEY",
      base_url: "https://example.invalid",
      ipus: { tiny: { id: "tiny-1", caps: [] } },
    },
  ],
};

function createHost(environment: Record<string, string> = { DEEPSEEK_API_KEY: "test-key", OTHER_API_KEY: "test-key" }) {
  const root = mkdtempSync(join(tmpdir(), "jardias3-runtime-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu: createFakeIPU(["好的"]),
    clock: createSteppingClock("2026-12-08 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
    runtime: { provider: "deepseek", ipu: "v4-flash", model: "deepseek-v4-flash" },
    catalog: [
      { provider: "deepseek", ipus: [{ name: "v4-flash", model: "deepseek-v4-flash", caps: ["text"] }, { name: "v4-pro", model: "deepseek-v4-pro", caps: ["text"] }] },
      { provider: "other", ipus: [{ name: "tiny", model: "tiny-1", caps: [] }] },
    ],
    ipuConfig: config,
    environment,
  });
  host.createCharacter({ name: "运行测试", systemPrompt: "你是运行测试角色。" });
  return { root, host };
}

test("运行时：update_runtime 换智能基元，下一轮用新模型", async () => {
  const { root, host } = createHost();

  const before = host.runtimeOf("运行测试");
  assert.equal(before.model, "deepseek-v4-flash");

  const outcome = await host.tools.invoke("运行测试", "update_runtime", { ipu: "v4-pro" });
  assert.equal(outcome.ok, true);
  assert.match(outcome.text, /^\[OK\] runtime updated: IPU=v4-pro/);

  const overridePath = characterRuntimePathOf(join(root, "运行测试"), "runtime.json");
  assert.ok(existsSync(overridePath), "runtime.json 应该落盘");
  assert.equal(JSON.parse(readFileSync(overridePath, "utf8")).ipu, "v4-pro");

  const after = host.runtimeOf("运行测试");
  assert.equal(after.model, "deepseek-v4-pro");
});

test("运行时：不存在的智能基元被拒绝，配置不变", async () => {
  const { host } = createHost();
  const outcome = await host.tools.invoke("运行测试", "update_runtime", { ipu: "v9-ultra" });
  assert.equal(outcome.ok, false);
  assert.match(outcome.text, /没有这个智能基元/);
  assert.equal(host.runtimeOf("运行测试").model, "deepseek-v4-flash");
});

test("运行时：温度写入并校验范围", async () => {
  const { host } = createHost();
  const ok = await host.tools.invoke("运行测试", "update_runtime", { temperature: 1.3 });
  assert.equal(ok.ok, true);
  assert.equal(host.runtimeOf("运行测试").temperature, 1.3);

  const tooHigh = await host.tools.invoke("运行测试", "update_runtime", { temperature: 5 });
  assert.equal(tooHigh.ok, false);
  assert.match(tooHigh.text, /0~2/);
});

test("运行时：跨供应商切换也能解析", async () => {
  const { host } = createHost();
  const outcome = await host.tools.invoke("运行测试", "update_runtime", { provider: "other", ipu: "tiny" });
  assert.equal(outcome.ok, true);
  assert.equal(host.runtimeOf("运行测试").provider, "other");
  assert.equal(host.runtimeOf("运行测试").model, "tiny-1");
});

test("运行时：缺少对应 API Key 的切换被拒绝", async () => {
  const { host } = createHost({ DEEPSEEK_API_KEY: "test-key" });
  const outcome = await host.tools.invoke("运行测试", "update_runtime", { provider: "other", ipu: "tiny" });
  assert.equal(outcome.ok, false);
  assert.match(outcome.text, /OTHER_API_KEY/);
  assert.equal(host.runtimeOf("运行测试").provider, "deepseek");
});

test("运行时：工具循环里切换后，下一轮立即换模型", async () => {
  const called: string[] = [];
  const first: IPU = {
    async complete() {
      return "不会用到";
    },
    async completeWithTools() {
      called.push("first");
      return { content: "", reasoning: "", toolCalls: [{ id: "c1", name: "switch_model", arguments: "{}" }] };
    },
  };
  const second: IPU = {
    async complete() {
      return "新模型汇报";
    },
    async completeWithTools() {
      called.push("second");
      return { content: "新模型汇报", reasoning: "", toolCalls: [] };
    },
  };
  let current = first;
  const result = await runToolLoop(
    {
      ipu: createDynamicIPU(() => current, first),
      invoker: {
        list: () => [{ name: "switch_model", description: "切换模型", parameters: {} }],
        invoke: async () => {
          current = second;
          return { ok: true, text: "已切换" };
        },
      },
    },
    { legacyMessages: [{ role: "user", content: "切换模型" }] },
  );
  assert.equal(result.finalText, "新模型汇报");
  assert.deepEqual(called, ["first", "second"]);
});

test("运行时：工具循环每轮前可刷新上下文帧", async () => {
  const requests: IPUToolRequest[] = [];
  let call = 0;
  const ipu: IPU = {
    async complete() {
      return "完成";
    },
    async completeWithTools(request) {
      requests.push(request);
      call += 1;
      if (call === 1) {
        return { content: "", reasoning: "", toolCalls: [{ id: "c1", name: "noop", arguments: "{}" }] };
      }
      return { content: "完成", reasoning: "", toolCalls: [] };
    },
  };
  const result = await runToolLoop(
    {
      ipu,
      invoker: {
        list: () => [{ name: "noop", description: "空操作", parameters: {} }],
        invoke: async () => ({ ok: true, text: "ok" }),
      },
      onBeforeRound: (frame, round) =>
        round === 2 ? frame.withSystemAppendix("运行时已更新") : frame,
    },
    { frame: createLooseFrame([{ role: "user", content: "开始" }]) },
  );
  assert.equal(result.finalText, "完成");
  assert.match(requests[1]!.messages[0]?.content ?? "", /运行时已更新/);
});
