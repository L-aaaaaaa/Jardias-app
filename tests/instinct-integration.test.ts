import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApplication } from "../src/app.ts";
import { createSteppingClock } from "../src/common/clock.ts";
import type { PyramidPolicy } from "../src/data-shape/config.ts";
import { appendCallEvent } from "../src/experience/call-store.ts";
import { characterRuntimePathOf } from "../src/character/character-paths.ts";
import {
  createFakeInstinctProvider,
  createInstinctService,
} from "../src/instinct/index.ts";
import { createCharacterReader } from "../src/server/characters.ts";
import { startViewerServer } from "../src/server/server.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";

const policy: PyramidPolicy = { triggerRounds: 2, levelThreshold: 2, compressionRatio: 0.33, maxLevel: 3 };
const CHARACTER = "20261217-直觉测试";

async function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-instinct-"));
  const directory = join(root, CHARACTER);
  const application = await createApplication({
    characterDirectory: directory,
    policy,
    ipu: createFakeIPU(["一轮正常回复。"]),
    clock: createSteppingClock("2026-12-17 09:00:00"),
  });
  await application.experience.runRound({ userText: "测试对话", assistantText: "连接正常。" });
  application.experience.persist({ systemPrompt: "你是测试员", userMessage: "继续" });
  await application.stop();

  const instinct = createInstinctService({
    provider: createFakeInstinctProvider({
      outputs: { "address-gate": { addressed: true } },
      usage: { inputTokens: 120, cachedInputTokens: 20, outputTokens: 8, reasoningTokens: 2 },
    }),
    environment: { JARDIAS_INSTINCT_ENABLED: "1" },
    clock: { now: () => "2026-12-17 10:00:00" },
    ledger: (event) => appendCallEvent(join(root, event.character), event),
  });
  const server = await startViewerServer({
    reader: createCharacterReader(root),
    instinct,
    port: 0,
  });
  return { root, server };
}

test("直觉层接口：POST /api/instinct/decide 产出决定并写入 instinct 轨道台账", async () => {
  const fixture = await createFixture();
  try {
    const response = await fetch(`${fixture.server.url}/api/instinct/decide`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        character: CHARACTER,
        turnId: "turn-a",
        capability: "address-gate",
        input: { text: `@${CHARACTER} 帮我打开设置` },
      }),
    });
    assert.equal(response.status, 200);
    const payload = (await response.json()) as { ok: boolean; value: unknown; lane?: string };
    assert.equal(payload.ok, true);
    assert.equal(payload.value, true);

    const lines = readFileSync(characterRuntimePathOf(join(fixture.root, CHARACTER), "calls.jsonl"), "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const ledger = lines.find((line) => line.lane === "instinct");
    assert.ok(ledger, "应写入一条 instinct 台账");
    assert.equal(ledger.capability, "address-gate");
    assert.equal(ledger.turnId, "turn-a");
    assert.equal(ledger.kind, "instinct");
    assert.equal(ledger.character, CHARACTER);
    assert.equal(ledger.inputTokens, 120);
    assert.equal(ledger.outputTokens, 8);
    assert.equal(ledger.round, 1);
  } finally {
    await fixture.server.close();
  }
});

test("直觉层接口：缺少 turnId 返回 400，未知能力返回 400，状态可读", async () => {
  const fixture = await createFixture();
  try {
    const missing = await fetch(`${fixture.server.url}/api/instinct/decide`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ character: CHARACTER, capability: "step-done", input: { step: "a", observation: "b" } }),
    });
    assert.equal(missing.status, 400);

    const unknown = await fetch(`${fixture.server.url}/api/instinct/decide`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        character: CHARACTER,
        turnId: "turn-b",
        capability: "not-a-capability",
        input: {},
      }),
    });
    assert.equal(unknown.status, 400);

    const status = await (await fetch(`${fixture.server.url}/api/instinct/status`)).json();
    assert.equal(status.enabled, true);
    assert.ok(Array.isArray(status.capabilities));
    assert.ok(status.capabilities.includes("address-gate"));
  } finally {
    await fixture.server.close();
  }
});
