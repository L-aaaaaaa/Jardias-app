import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { migrateRoleRuntime } from "../src/character/migrate-role-runtime.ts";
import { ROLE_RUNTIME_FILES, roleRuntimeDirectoryOf } from "../src/character/role-paths.ts";

test("角色目录清理：宿主运行时文件迁到 runtime，角色语义文件留在原处", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-role-runtime-"));
  const characterRoot = join(root, "character_data");
  const role = join(characterRoot, "测试员");
  mkdirSync(join(role, "context"), { recursive: true });
  mkdirSync(join(role, "context-snapshots", "turn-1"), { recursive: true });
  mkdirSync(join(role, "summaries", "L1"), { recursive: true });
  writeFileSync(join(role, "config.json"), "{\"identity\":{\"system_prompt\":\"x\"}}\n");
  writeFileSync(join(role, "history.json"), "[]\n");
  writeFileSync(join(role, "experience.md"), "# experience\n");
  writeFileSync(join(role, "tasks.json"), "[]\n");
  writeFileSync(join(role, "summaries", "L1", "s.json"), "{}\n");
  writeFileSync(join(role, "runtime.json"), "{\"ipu\":\"x\"}\n");
  writeFileSync(join(role, "state.json"), "{}\n");
  writeFileSync(join(role, "usage.json"), "{}\n");
  writeFileSync(join(role, "calls.jsonl"), "{}\n");
  writeFileSync(join(role, "cache-attribution-overrides.json"), "{}\n");
  writeFileSync(join(role, "context", "msg1-prefix.json"), "{}\n");
  writeFileSync(join(role, "context-snapshots", "turn-1", "round-1-request.json"), "{}\n");
  writeFileSync(join(role, "history.json.bak-old"), "[]\n");

  const result = migrateRoleRuntime(role);
  const runtime = roleRuntimeDirectoryOf(role);
  assert.equal(result.conflicts.length, 0);
  assert.ok(existsSync(join(runtime, ROLE_RUNTIME_FILES.runtime)));
  assert.ok(existsSync(join(runtime, ROLE_RUNTIME_FILES.state)));
  assert.ok(existsSync(join(runtime, ROLE_RUNTIME_FILES.usage)));
  assert.ok(existsSync(join(runtime, ROLE_RUNTIME_FILES.calls)));
  assert.ok(existsSync(join(runtime, ROLE_RUNTIME_FILES.msg1Prefix)));
  assert.ok(existsSync(join(runtime, ROLE_RUNTIME_FILES.contextSnapshots, "turn-1", "round-1-request.json")));
  assert.ok(existsSync(join(runtime, ROLE_RUNTIME_FILES.backups, "history.json.bak-old")));

  // 角色语义数据不迁走。
  assert.ok(existsSync(join(role, "config.json")));
  assert.ok(existsSync(join(role, "history.json")));
  assert.ok(existsSync(join(role, "experience.md")));
  assert.ok(existsSync(join(role, "tasks.json")));
  assert.ok(existsSync(join(role, "summaries", "L1", "s.json")));
  assert.equal(existsSync(join(role, "calls.jsonl")), false);
  assert.equal(existsSync(join(role, "runtime.json")), false);
  assert.equal(existsSync(join(role, "context")), false);

  // 幂等：第二次没有可迁移项。
  const second = migrateRoleRuntime(role);
  assert.deepEqual(second.moved, []);
  assert.deepEqual(second.conflicts, []);
});
