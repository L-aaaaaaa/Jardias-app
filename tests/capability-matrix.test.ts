import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createProtocolIPU } from "../src/yinao/protocols/index.ts";
import { normalizeCapabilities, supports } from "../src/yinao/capabilities.ts";
import { createModelRegistry } from "../src/yinao/registry.ts";
import type { IPUConfigFile } from "../src/config/ipu-config.ts";

function sourceFiles(directory: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) results.push(...sourceFiles(path));
    else if (entry.isFile() && path.endsWith(".ts")) results.push(path);
  }
  return results;
}

test("能力矩阵：业务代码不按 provider 写分支", () => {
  const offenders: string[] = [];
  for (const file of sourceFiles("src")) {
    const text = readFileSync(file, "utf8");
    if (/provider\s*===\s*["'](?!string)/.test(text)) offenders.push(file);
  }
  assert.deepEqual(offenders, [], "业务代码不应出现 provider === '...' 分支");
});

test("能力矩阵：配置里的模型能力形状合法，协议都能创建", () => {
  const config = JSON.parse(readFileSync("ipu_config.json", "utf8")) as IPUConfigFile;
  const registry = createModelRegistry(config);
  const protocols = new Set(["chat", "openai-chat", "openai-responses", "anthropic"]);
  const inputs = new Set(["text", "image", "video", "file"]);
  for (const provider of config.providers) {
    for (const [name, entry] of Object.entries(provider.ipus)) {
      const capabilities = normalizeCapabilities(entry.capabilities ?? entry.caps);
      for (const modality of capabilities.input) assert.ok(inputs.has(modality), `${provider.name}/${name}: 未知输入模态 ${modality}`);
      for (const protocol of capabilities.protocols) {
        assert.ok(protocols.has(protocol), `${provider.name}/${name}: 未知协议 ${protocol}`);
      }
      const profile = registry.get(provider.name, name);
      assert.ok(profile, `注册表应能解析 ${provider.name}/${name}`);
      if (profile) {
        assert.equal(typeof supports(profile, "text"), "boolean");
      }
    }
  }

  for (const protocol of ["openai-chat", "openai-responses", "anthropic"]) {
    const ipu = createProtocolIPU(protocol, {
      baseUrl: "https://example.invalid/v1",
      apiKey: "k",
      model: "m",
      fetchImpl: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch,
    });
    assert.equal(typeof ipu.complete, "function", `${protocol} 应能创建`);
  }
  assert.throws(() => createProtocolIPU("unknown", { baseUrl: "https://example.invalid", apiKey: "k", model: "m" }), /未知的协议/);
});
