import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createFeishuConnector } from "../src/connectors/feishu.ts";
import { createCharacterHost } from "../src/server/host.ts";

test("连接器：未配置时明确报未启用，配置后按飞书 webhook 发送", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-feishu-"));
  const file = join(root, "connectors.json");
  const unconfigured = createFeishuConnector(file, {});
  assert.equal(unconfigured.configured(), false);
  const missing = await unconfigured.sendText("你好");
  assert.equal(missing.ok, false);
  assert.match(missing.text, /未配置|FEISHU_WEBHOOK_URL/);

  writeFileSync(file, JSON.stringify({ feishuWebhook: "https://example.invalid/hook" }), "utf8");
  const connector = createFeishuConnector(file, {});
  assert.equal(connector.configured(), true);
  let captured: Record<string, unknown> = {};
  const ok = await connector.sendText("提醒喝水", (async (_url: string, init?: RequestInit) => {
    captured = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(JSON.stringify({ code: 0, msg: "success" }), { status: 200 });
  }) as unknown as typeof fetch);
  assert.equal(ok.ok, true);
  assert.deepEqual(captured, { msg_type: "text", content: { text: "提醒喝水" } });

  const failed = await connector.sendText("再试", (async () =>
    new Response(JSON.stringify({ code: 19001, msg: "bad webhook" }), { status: 200 })) as unknown as typeof fetch);
  assert.equal(failed.ok, false);
  assert.match(failed.text, /code=19001/);
});

test("连接器：webhook 只接受 http/https，非法配置明确拒绝", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-feishu-url-"));
  const file = join(root, "connectors.json");
  writeFileSync(file, JSON.stringify({ feishuWebhook: "not a url" }), "utf8");
  const bad = createFeishuConnector(file, {});
  const invalid = await bad.sendText("你好");
  assert.equal(invalid.ok, false);
  assert.match(invalid.text, /合法 URL/);

  writeFileSync(file, JSON.stringify({ feishuWebhook: "file:///etc/passwd" }), "utf8");
  const unsafe = await createFeishuConnector(file, {}).sendText("你好");
  assert.equal(unsafe.ok, false);
  assert.match(unsafe.text, /http\/https/);
});

test("连接器工具：feishu_notify 走同一连接器", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-feishu-host-"));
  const connector = {
    configured: () => true,
    async sendText(text: string) {
      return { ok: true, text: `fake:${text}` };
    },
  };
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-09 09:00:00"),
    workspaceDirectory: join(root, "workspace"),
    feishu: connector,
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const sent = await host.tools.invoke("甲", "feishu_notify", { text: "开会了" });
  assert.equal(sent.ok, true);
  assert.equal(sent.text, "fake:开会了");
});
