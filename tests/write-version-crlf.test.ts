import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createPreferencesStore } from "../src/server/preferences.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-fs-version-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  const preferences = createPreferencesStore(join(root, "ui_state", "preferences.json"), {
    characterDirectory: join(root, "ui_state", "character-preferences"),
  });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-12 23:00:00"),
    workspaceDirectory: workspace,
    preferences,
    blockingApprovals: false,
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  return { host, workspace };
}

async function approveLast(host: ReturnType<typeof fixture>["host"]): Promise<void> {
  const pending = host.approvals.list("pending");
  assert.ok(pending.length > 0, "应有一个待审批写入");
  await host.approve(pending[pending.length - 1].id, "user");
}

test("patch_file：CRLF 文件用 LF old_text 也能命中，并保留 CRLF", async () => {
  const { host, workspace } = fixture();
  writeFileSync(join(workspace, "crlf.txt"), "one\r\nold\r\nthree\r\n", "utf8");
  const submitted = await host.tools.invoke("甲", "patch_file", {
    path: "crlf.txt",
    old_text: "old",
    new_text: "NEW",
  });
  assert.match(submitted.text, /已提交审批/);
  await approveLast(host);
  assert.equal(readFileSync(join(workspace, "crlf.txt"), "utf8"), "one\r\nNEW\r\nthree\r\n");
});

test("patch_file：同一基线的第二个待审批写入返回 FS_STALE_VERSION，不覆盖第一个结果", async () => {
  const { host, workspace } = fixture();
  writeFileSync(join(workspace, "race.txt"), "old\n", "utf8");
  const first = await host.tools.invoke("甲", "patch_file", { path: "race.txt", old_text: "old", new_text: "first" });
  const second = await host.tools.invoke("甲", "patch_file", { path: "race.txt", old_text: "old", new_text: "second" });
  assert.match(first.text, /已提交审批/);
  assert.match(second.text, /已提交审批/);
  const pending = host.approvals.list("pending");
  assert.equal(pending.length, 2);
  await host.approve(pending[0].id, "user");
  await host.approve(pending[1].id, "user");
  assert.equal(readFileSync(join(workspace, "race.txt"), "utf8"), "first\n");
  assert.match(host.approvals.get(pending[1].id)?.result?.text ?? "", /FS_STALE_VERSION/);
});

test("审批记录保留 _why，审批卡可显示申请原因", async () => {
  const { host, workspace } = fixture();
  writeFileSync(join(workspace, "why.txt"), "old\n", "utf8");
  await host.tools.invoke("甲", "patch_file", {
    path: "why.txt",
    old_text: "old",
    new_text: "new",
    _why: "验证审批原因进入记录",
  });
  const pending = host.approvals.list("pending");
  assert.equal(pending.length, 1);
  assert.equal(pending[0].reason, "验证审批原因进入记录");
});
