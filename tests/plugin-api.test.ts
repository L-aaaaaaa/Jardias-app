import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
// @ts-expect-error 插件是纯 JS，没有类型声明
import { createApiResource } from "../dsh-plugin/index.js";

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-api-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "界面测试", systemPrompt: "你是界面测试角色。" });
  return { root, host, resource: createApiResource(async () => host) };
}

function get(resource: (request: Request) => Promise<Response>, path: string): Promise<Response> {
  return resource(new Request(`http://127.0.0.1/jardias/api/${path}`));
}

test("页面接口：角色列表带上下文统计", async () => {
  const { resource } = createFixture();
  const response = await get(resource, "characters");
  assert.equal(response.status, 200);
  const payload = (await response.json()) as { characters: Array<{ name: string; stats: { timelineCount: number } }> };
  assert.equal(payload.characters.length, 1);
  assert.equal(payload.characters[0].name, "界面测试");
  assert.equal(typeof payload.characters[0].stats.timelineCount, "number");
});

test("页面接口：历史与用量", async () => {
  const { host, resource } = createFixture();
  await host.chat.send({ name: "界面测试", text: "你好" });

  const history = (await (await get(resource, "characters/%E7%95%8C%E9%9D%A2%E6%B5%8B%E8%AF%95/history?limit=10")).json()) as { messages: Array<{ role: string }> };
  assert.ok(history.messages.length >= 2);
  assert.equal(history.messages[0].role, "user");

  const usage = (await (await get(resource, "characters/%E7%95%8C%E9%9D%A2%E6%B5%8B%E8%AF%95/usage")).json()) as { usage: { turns: number } };
  assert.equal(usage.usage.turns, 1);

  const experience = (await (await get(resource, "characters/%E7%95%8C%E9%9D%A2%E6%B5%8B%E8%AF%95/experience")).json()) as {
    markdown: string;
    stats: { timelineCount: number };
  };
  assert.match(experience.markdown, /界面测试/);
  assert.equal(typeof experience.stats.timelineCount, "number");
});

test("页面接口：待审批列表与批准", async () => {
  const { host, resource } = createFixture();
  await host.tools.invoke("界面测试", "write_file", { path: "a.txt", content: "x" });
  const pending = (await (await get(resource, "approvals")).json()) as { approvals: Array<{ id: string }> };
  assert.equal(pending.approvals.length, 1);
  const id = pending.approvals[0].id;

  const approved = await resource(
    new Request("http://127.0.0.1/jardias/api/approve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id }),
    }),
  );
  assert.equal(approved.status, 200);
  const after = (await (await get(resource, "approvals")).json()) as { approvals: unknown[] };
  assert.equal(after.approvals.length, 0);
});

test("页面接口：发消息走真实回合", async () => {
  const { resource } = createFixture();
  const response = await resource(
    new Request("http://127.0.0.1/jardias/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ character: "界面测试", message: "说一句话" }),
    }),
  );
  assert.equal(response.status, 200);
  const payload = (await response.json()) as { ok: boolean; reply?: string };
  assert.equal(payload.ok, true);
  assert.ok(String(payload.reply).length > 0);
});

test("页面接口：未知路径 404", async () => {
  const { resource } = createFixture();
  const response = await get(resource, "nope");
  assert.equal(response.status, 404);
});


