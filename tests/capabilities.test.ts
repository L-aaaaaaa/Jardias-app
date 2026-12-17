import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { capabilityCatalog } from "../src/server/capabilities.ts";
import { createCapabilityStore } from "../src/server/capability-store.ts";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { startViewerServer } from "../src/server/server.ts";

test("能力目录：A/B/C 齐全、ID 唯一、C 级无开关", () => {
  const entries = capabilityCatalog();
  assert.ok(entries.some((entry) => entry.level === "A"));
  assert.ok(entries.some((entry) => entry.level === "B"));
  assert.ok(entries.some((entry) => entry.level === "C"));
  assert.equal(new Set(entries.map((entry) => entry.id)).size, entries.length);
  for (const entry of entries) {
    assert.equal(typeof entry.label, "string");
    assert.ok(entry.label.length > 0);
    assert.equal(typeof entry.usage, "string");
    if (entry.level === "C") {
      assert.equal(entry.canEnable, false);
      assert.equal(entry.canInstall, false);
    }
    if (entry.level === "A") assert.equal(entry.canInstall, true);
    if (entry.level === "B") assert.equal(entry.canInstall, false);
  }
});

test("能力状态：A 的 enabled/installed 落盘，重复读取一致", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-capabilities-"));
  const file = join(root, "capabilities.json");
  const store = createCapabilityStore(file);
  assert.deepEqual(store.get("cap:web"), { enabled: true, installed: true });
  assert.deepEqual(store.update("cap:web", { enabled: false }), { enabled: false, installed: true });
  assert.deepEqual(store.update("cap:web", { installed: false }), { enabled: false, installed: false });
  const reopened = createCapabilityStore(file);
  assert.deepEqual(reopened.get("cap:web"), { enabled: false, installed: false });
  assert.match(readFileSync(file, "utf8"), /cap:web/);
});

test("A 级开关影响工具可见性：停用 web 后 web_fetch 消失并拒绝调用", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-capability-tools-"));
  const store = createCapabilityStore(join(root, "capabilities.json"));
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-13 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
    capabilityStore: store,
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  assert.ok(host.tools.list("甲").some((tool) => tool.name === "web_fetch"));
  store.update("cap:web", { enabled: false });
  assert.equal(host.tools.list("甲").some((tool) => tool.name === "web_fetch"), false);
  const result = await host.tools.invoke("甲", "web_fetch", { url: "https://example.com" });
  assert.equal(result.ok, false);
  assert.match(result.text, /停用/);
});

test("能力 API：A 可改启用/拔插，B 只允许启用，C 拒绝切换", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-capability-api-"));
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-13 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  const capabilities = createCapabilityStore(join(root, "capabilities.json"));
  const server = await startViewerServer({
    reader: host.reader,
    chat: host.chat,
    tools: host.tools,
    approvals: host.approvals,
    capabilities,
    port: 0,
  });
  try {
    const a = await fetch(`${server.url}/api/capabilities/${encodeURIComponent("cap:web")}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false, installed: false }),
    });
    assert.equal(a.status, 200);
    assert.deepEqual((await a.json()).capability.enabled, false);
    assert.deepEqual((await fetch(`${server.url}/api/capabilities/${encodeURIComponent("cap:shell")}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ installed: false }),
    })).status, 403);
    assert.equal((await fetch(`${server.url}/api/capabilities/${encodeURIComponent("ui:experience")}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    })).status, 403);
  } finally {
    await server.close();
  }
});
