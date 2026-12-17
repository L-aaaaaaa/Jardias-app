import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

function hangingIPU(): IPU {
  return {
    complete(request, signal) {
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => resolve(`回答：${request.purpose}`), 5000);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new Error("aborted"));
        });
      });
    },
    completeWithTools(_request, signal) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve({ content: "好", reasoning: "", toolCalls: [] }), 5000);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new Error("aborted"));
        });
      });
    },
  };
}

test("停止生成：中断在途回合，空闲时返回 false", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-cancel-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: hangingIPU(),
    clock: createSteppingClock("2026-12-08 12:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "取消角色", systemPrompt: "你是取消角色。" });

  const pending = host.chat.send({ name: "取消角色", text: "慢慢回答" });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(host.isRunning("取消角色"), true);
  assert.equal(host.cancelTurn("取消角色"), true);

  const outcome = await pending;
  assert.equal(outcome.ok, false);
  assert.match(String(outcome.error ?? ""), /abort|停止/i);
  assert.equal(host.isRunning("取消角色"), false);
  assert.equal(host.cancelTurn("取消角色"), false);
});
