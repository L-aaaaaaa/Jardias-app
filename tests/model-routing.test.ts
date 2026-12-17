import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCharacterReader } from "../src/server/characters.ts";
import { createModelRoutingStore } from "../src/server/model-routing.ts";
import { startViewerServer } from "../src/server/server.ts";
import { parseQuota } from "../src/minimax/quota.ts";

test("模型分工：三个槽独立、可清空、按 purpose 选摘要槽", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-routing-"));
  const file = join(root, "model-routing.json");
  const store = createModelRoutingStore(file);
  assert.deepEqual(store.read(), {});
  const fallback = { provider: "minimax", ipu: "M4" };
  assert.deepEqual(store.slotFor("chat", fallback), fallback);

  store.update({
    main: { provider: "minimax", ipu: "M4" },
    summary: { provider: "minimax", ipu: "M3.1-flash" },
    subagent: { provider: "minimax", ipu: "M3.1-flash" },
  });
  assert.deepEqual(store.slotFor("chat", fallback), { provider: "minimax", ipu: "M4" });
  assert.deepEqual(store.slotFor("distill_history", fallback), { provider: "minimax", ipu: "M3.1-flash" });
  assert.deepEqual(store.slotFor("archive_recent", fallback), { provider: "minimax", ipu: "M3.1-flash" });
  assert.deepEqual(store.slotFor("review", fallback), { provider: "minimax", ipu: "M3.1-flash" });
  // 同一轮多次解析必须稳定（不来回切模型，前缀缓存才有效）。
  assert.deepEqual(store.slotFor("chat", fallback), store.slotFor("chat", fallback));

  store.update({ summary: null });
  assert.deepEqual(store.slotFor("distill_history", fallback), { provider: "minimax", ipu: "M4" });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
    main: { provider: "minimax", ipu: "M4" },
    subagent: { provider: "minimax", ipu: "M3.1-flash" },
  });
});

test("模型分工接口：GET 回读、PUT 校验目录外的模型", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-routing-api-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const store = createModelRoutingStore(join(root, "model-routing.json"));
  const server = await startViewerServer({
    reader: createCharacterReader(join(root, "characters")),
    routing: store,
    validateModelSlot: (slot) => slot.provider === "minimax",
    port: 0,
  });
  try {
    const created = await fetch(`${server.url}/api/model-routing`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ main: { provider: "minimax", ipu: "M4" }, summary: { provider: "minimax", ipu: "M3.1-flash" } }),
    });
    assert.equal(created.status, 200);
    const read = await (await fetch(`${server.url}/api/model-routing`)).json();
    assert.equal(read.routing.summary.ipu, "M3.1-flash");
    const rejected = await fetch(`${server.url}/api/model-routing`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ main: { provider: "deepseek", ipu: "v4-flash" } }),
    });
    assert.equal(rejected.status, 400);
  } finally {
    await server.close();
  }
});

test("额度：解析周/5h 窗口，接口返回同一结构", async () => {
  const snapshot = parseQuota({
    model_remains: [
      {
        start_time: 1796742448453,
        end_time: 1796760448453,
        current_interval_remaining_percent: 99,
        current_weekly_remaining_percent: 92,
        weekly_start_time: 1796736231054,
        weekly_end_time: 1797341031054,
        model_name: "general",
      },
    ],
    base_resp: { status_code: 0 },
  });
  assert.equal(snapshot.models.length, 1);
  assert.equal(snapshot.models[0].weekly.remainingPercent, 92);
  assert.equal(snapshot.models[0].interval.remainingPercent, 99);
  assert.equal(snapshot.models[0].weekly.endTime, 1797341031054);

  const root = mkdtempSync(join(tmpdir(), "jardias3-quota-api-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const server = await startViewerServer({
    reader: createCharacterReader(join(root, "characters")),
    quota: async () => snapshot,
    port: 0,
  });
  try {
    const payload = await (await fetch(`${server.url}/api/quota`)).json();
    assert.equal(payload.quota.models[0].weekly.remainingPercent, 92);
  } finally {
    await server.close();
  }
});
