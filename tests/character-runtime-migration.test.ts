import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { migrateCharacterRuntime } from "../src/character/migrate-character-runtime.ts";
import { CHARACTER_RUNTIME_FILES, characterRuntimeDirectoryOf } from "../src/character/character-paths.ts";

test("角色目录清理：宿主运行时文件迁到 runtime，角色语义文件留在原处", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-character-runtime-"));
  const characterRoot = join(root, "character_data");
  const character = join(characterRoot, "测试员");
  mkdirSync(join(character, "context"), { recursive: true });
  mkdirSync(join(character, "context-snapshots", "turn-1"), { recursive: true });
  mkdirSync(join(character, "summaries", "L1"), { recursive: true });
  writeFileSync(join(character, "config.json"), "{\"identity\":{\"system_prompt\":\"x\"}}\n");
  writeFileSync(join(character, "history.json"), "[]\n");
  writeFileSync(join(character, "experience.md"), "# experience\n");
  writeFileSync(join(character, "tasks.json"), "[]\n");
  writeFileSync(join(character, "summaries", "L1", "s.json"), "{}\n");
  writeFileSync(join(character, "runtime.json"), "{\"ipu\":\"x\"}\n");
  writeFileSync(join(character, "state.json"), "{}\n");
  writeFileSync(join(character, "usage.json"), "{}\n");
  writeFileSync(join(character, "calls.jsonl"), "{}\n");
  writeFileSync(join(character, "cache-attribution-overrides.json"), "{}\n");
  writeFileSync(join(character, "context", "msg1-prefix.json"), "{}\n");
  writeFileSync(join(character, "context-snapshots", "turn-1", "round-1-request.json"), "{}\n");
  writeFileSync(join(character, "history.json.bak-old"), "[]\n");

  const result = migrateCharacterRuntime(character);
  const runtime = characterRuntimeDirectoryOf(character);
  assert.equal(result.conflicts.length, 0);
  assert.ok(existsSync(join(runtime, CHARACTER_RUNTIME_FILES.runtime)));
  assert.ok(existsSync(join(runtime, CHARACTER_RUNTIME_FILES.state)));
  assert.ok(existsSync(join(runtime, CHARACTER_RUNTIME_FILES.usage)));
  assert.ok(existsSync(join(runtime, CHARACTER_RUNTIME_FILES.calls)));
  assert.ok(existsSync(join(runtime, CHARACTER_RUNTIME_FILES.msg1Prefix)));
  assert.ok(existsSync(join(runtime, CHARACTER_RUNTIME_FILES.contextSnapshots, "turn-1", "round-1-request.json")));
  assert.ok(existsSync(join(runtime, CHARACTER_RUNTIME_FILES.backups, "history.json.bak-old")));

  // 角色语义数据不迁走。
  assert.ok(existsSync(join(character, "config.json")));
  assert.ok(existsSync(join(character, "history.json")));
  assert.ok(existsSync(join(character, "experience.md")));
  assert.ok(existsSync(join(character, "tasks.json")));
  assert.ok(existsSync(join(character, "summaries", "L1", "s.json")));
  assert.equal(existsSync(join(character, "calls.jsonl")), false);
  assert.equal(existsSync(join(character, "runtime.json")), false);
  assert.equal(existsSync(join(character, "context")), false);

  // 幂等：第二次没有可迁移项。
  const second = migrateCharacterRuntime(character);
  assert.deepEqual(second.moved, []);
  assert.deepEqual(second.conflicts, []);
});
