import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { readCallEvents } from "../src/experience/call-store.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

test("send_to_character：目标角色也写入调用事件和缓存 token", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-send-usage-"));
  const ipu: IPU = {
    async complete() {
      return "fallback";
    },
    async completeWithTools() {
      return {
        content: "收到。",
        toolCalls: [],
        usage: { inputTokens: 120, cachedInputTokens: 100, outputTokens: 20 },
        finishReason: "stop",
      };
    },
  };
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-17 22:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  mkdirSync(join(root, "workspace"), { recursive: true });
  host.createCharacter({ name: "法官", systemPrompt: "你是法官。" });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });

  const outcome = await host.tools.invoke("法官", "send_to_character", {
    target: "甲",
    message: "收到请回复。",
  });
  assert.equal(outcome.ok, true);
  assert.match(outcome.text, /收到。/);

  const calls = readCallEvents(join(root, "甲"));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].character, "甲");
  assert.equal(calls[0].inputTokens, 120);
  assert.equal(calls[0].cachedInputTokens, 100);
  assert.equal(calls[0].outputTokens, 20);
});
