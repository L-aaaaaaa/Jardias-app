import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createPreferencesStore } from "../src/server/preferences.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-approval-signal-"));
  const preferences = createPreferencesStore(join(root, "ui_state", "preferences.json"), {
    characterDirectory: join(root, "ui_state", "character-preferences"),
  });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-12 23:50:00"),
    workspaceDirectory: join(root, "workspace"),
    preferences,
    blockingApprovals: true,
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  return host;
}

test("审批：callId 写入记录，AbortSignal 取消后工具不会永久挂住", async () => {
  const host = fixture();
  const controller = new AbortController();
  const running = host.tools.invoke(
    "甲",
    "write_file",
    { path: "abort.txt", content: "no", _why: "取消测试" },
    undefined,
    controller.signal,
    "call-abort-1",
  );
  await new Promise((resolve) => setImmediate(resolve));
  const pending = host.approvals.list("pending");
  assert.equal(pending.length, 1);
  assert.equal(pending[0].callId, "call-abort-1");
  controller.abort();
  const outcome = await running;
  assert.equal(outcome.ok, false);
  assert.match(outcome.text, /中断|取消/);
  assert.equal(host.approvals.list("pending").length, 0);
});
