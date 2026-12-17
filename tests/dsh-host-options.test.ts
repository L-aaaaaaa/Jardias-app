import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLocalHostOptions } from "../dsh-plugin/host-options.js";

test("DSH 插件宿主选项：偏好、白名单、工作区、资料库与技能目录和界面宿主对齐", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "jardias3-dsh-host-"));
  mkdirSync(join(repoRoot, "ui_state", "character-preferences"), { recursive: true });
  writeFileSync(
    join(repoRoot, "ui_state", "character-preferences", "甲.json"),
    JSON.stringify({ allowedPaths: [repoRoot] }),
    "utf8",
  );
  const options = createLocalHostOptions({
    repoRoot,
    workspaceDirectory: join(repoRoot, "workspace"),
    now: "2026-12-11T00:00:00.000Z",
  });
  assert.deepEqual(options.preferences.read("甲").allowedPaths, [repoRoot]);
  assert.equal(options.workspaces.current().path, join(repoRoot, "workspace"));
  assert.equal(options.skillsDirectory, join(repoRoot, "skills"));
  assert.ok(options.library, "资料库要传给宿主，read_image 才注册");
  assert.equal(options.approvalAuditPath, join(repoRoot, "ui_state", "approvals", "audit.jsonl"));
});
