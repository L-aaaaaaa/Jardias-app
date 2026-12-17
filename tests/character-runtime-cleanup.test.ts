import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { characterRuntimeDirectoryOf } from "../src/character/character-paths.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

const quietIpu: IPU = {
  async complete() {
    return "收到";
  },
};

function createHost() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-runtime-cleanup-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu: quietIpu,
    clock: createSteppingClock("2026-12-17 21:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  mkdirSync(join(root, "workspace"), { recursive: true });
  return { root, host };
}

test("新建同名角色时不继承上一任的运行时数据", () => {
  const { root, host } = createHost();
  host.createCharacter({ name: "复用角色", systemPrompt: "你是复用角色。" });
  const runtime = characterRuntimeDirectoryOf(join(root, "复用角色"));
  mkdirSync(runtime, { recursive: true });
  writeFileSync(join(runtime, "usage.json"), '{"turns":99}\n', "utf8");
  writeFileSync(join(runtime, "calls.jsonl"), '{"at":"2026-12-01 00:00:00"}\n', "utf8");

  rmSync(join(root, "复用角色"), { recursive: true, force: true });
  host.createCharacter({ name: "复用角色", systemPrompt: "你是新的复用角色。" });

  assert.equal(existsSync(join(runtime, "usage.json")), false);
  assert.equal(existsSync(join(runtime, "calls.jsonl")), false);
});

test("重置角色时清空运行时数据", () => {
  const { root, host } = createHost();
  host.createCharacter({ name: "重置角色", systemPrompt: "你是重置角色。" });
  const runtime = characterRuntimeDirectoryOf(join(root, "重置角色"));
  mkdirSync(runtime, { recursive: true });
  writeFileSync(join(runtime, "usage.json"), '{"turns":99}\n', "utf8");

  const result = host.resetCharacter("重置角色");

  assert.equal(result.ok, true);
  assert.equal(existsSync(join(runtime, "usage.json")), false);
});
