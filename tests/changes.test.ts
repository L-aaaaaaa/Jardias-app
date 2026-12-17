import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createChangeTracker, diffForFile } from "../src/server/change-tracker.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createPreferencesStore } from "../src/server/preferences.ts";
import { startViewerServer } from "../src/server/server.ts";

test("改动集：记录、回滚快照、无快照回滚即删除", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-changes-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, "a.txt"), "第二版", "utf8");
  const snapshot = join(root, "snap-a.txt");
  writeFileSync(snapshot, "第一版", "utf8");
  const tracker = createChangeTracker(join(root, "changes.json"));

  const overwrite = tracker.record({ characterName: "甲", tool: "write_file", path: "a.txt", at: "t1", snapshotPath: snapshot });
  const created = tracker.record({ characterName: "甲", tool: "write_file", path: "new.txt", at: "t2" });
  assert.deepEqual(tracker.list("甲").map((entry) => entry.id), [created.id, overwrite.id]);

  assert.equal(tracker.rollback(overwrite.id, workspace).ok, true);
  assert.equal(readFileSync(join(workspace, "a.txt"), "utf8"), "第一版");
  writeFileSync(join(workspace, "new.txt"), "临时", "utf8");
  assert.equal(tracker.rollback(created.id, workspace).ok, true);
  assert.equal(existsSync(join(workspace, "new.txt")), false);
  assert.equal(diffForFile(workspace, "a.txt"), "", "非 git 仓库没有 diff");
});

test("改动集：写入工具自动登记，接口能看 diff 条目并回滚", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-changes-api-"));
  const workspace = join(root, "workspace");
  const uiState = join(root, "ui_state");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(uiState, { recursive: true });
  writeFileSync(join(workspace, "a.txt"), "旧", "utf8");
  const preferences = createPreferencesStore(join(uiState, "preferences.json"));
  const changes = createChangeTracker(join(uiState, "changes.json"));
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 09:00:00"),
    workspaceDirectory: workspace,
    preferences,
    changes,
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  await host.tools.invoke("甲", "write_file", { path: "a.txt", content: "新" });
  const pending = host.approvals.list("pending");
  await host.approvals.approve(pending[0].id, "用户");
  const recorded = changes.list("甲");
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].path, "a.txt");
  assert.ok(recorded[0].snapshotPath);

  const server = await startViewerServer({
    reader: host.reader,
    workspacePath: () => workspace,
    changes,
    port: 0,
  });
  try {
    const listed = await (await fetch(`${server.url}/api/changes?character=${encodeURIComponent("甲")}`)).json();
    assert.equal(listed.changes.length, 1);
    assert.equal(typeof listed.changes[0].diff, "string");
    const rolled = await fetch(`${server.url}/api/changes/${recorded[0].id}/rollback`, { method: "POST" });
    assert.equal(rolled.status, 200);
    assert.equal(readFileSync(join(workspace, "a.txt"), "utf8"), "旧");
  } finally {
    await server.close();
  }
});
