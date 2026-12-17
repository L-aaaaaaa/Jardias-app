import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createPreferencesStore } from "../src/server/preferences.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-apply-patch-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  const preferences = createPreferencesStore(join(root, "ui_state", "preferences.json"), {
    characterDirectory: join(root, "ui_state", "character-preferences"),
  });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-12 23:40:00"),
    workspaceDirectory: workspace,
    preferences,
    blockingApprovals: false,
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  return { host, workspace };
}

async function approveAll(host: ReturnType<typeof fixture>["host"]): Promise<void> {
  for (const item of host.approvals.list("pending")) await host.approve(item.id, "user");
}

test("apply_patch：DSH fs-patch 解析，多文件 add/update/delete", async () => {
  const { host, workspace } = fixture();
  writeFileSync(join(workspace, "existing.txt"), "old\n", "utf8");
  writeFileSync(join(workspace, "gone.txt"), "bye\n", "utf8");
  const patch = [
    "*** Begin Patch",
    "*** Add File: added.txt",
    "+hello",
    "*** Update File: existing.txt",
    "@@",
    "-old",
    "+new",
    "*** Delete File: gone.txt",
    "*** End Patch",
  ].join("\n");
  const submitted = await host.tools.invoke("甲", "apply_patch", { patch });
  assert.match(submitted.text, /已提交审批/);
  await approveAll(host);
  assert.equal(readFileSync(join(workspace, "added.txt"), "utf8"), "hello\n");
  assert.equal(readFileSync(join(workspace, "existing.txt"), "utf8"), "new\n");
  assert.equal(existsSync(join(workspace, "gone.txt")), false);
});

test("apply_patch：CRLF 保持，且同基线第二个补丁 stale", async () => {
  const { host, workspace } = fixture();
  writeFileSync(join(workspace, "crlf.txt"), "old\r\n", "utf8");
  const patch = ["*** Begin Patch", "*** Update File: crlf.txt", "@@", "-old", "+first", "*** End Patch"].join("\n");
  const first = await host.tools.invoke("甲", "apply_patch", { patch });
  const second = await host.tools.invoke("甲", "apply_patch", { patch: patch.replace("+first", "+second") });
  assert.match(first.text, /已提交审批/);
  assert.match(second.text, /已提交审批/);
  const pending = host.approvals.list("pending");
  assert.equal(pending.length, 2);
  await host.approve(pending[0].id, "user");
  await host.approve(pending[1].id, "user");
  assert.equal(readFileSync(join(workspace, "crlf.txt"), "utf8"), "first\r\n");
  assert.match(host.approvals.get(pending[1].id)?.result?.text ?? "", /FS_STALE_VERSION/);
});
