import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

test("工具轮中断：已发生的 tool call/取消结果要落历史，刷新不丢气泡", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-live-journal-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-12 19:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const experience = host.experienceOf("甲");
  await assert.rejects(
    experience.runTurn({
      systemPrompt: "你是甲。",
      generate: async (_frame, _onReasoning, _signal, onEvent) => {
        onEvent?.({ kind: "tool/call", id: "call-live-1", name: "git_status", arguments: {} });
        throw new Error("用户取消审批");
      },
    }),
    /用户取消审批/,
  );
  const history = experience.history();
  const call = history.find((message) => message.role === "assistant" && message.toolCalls?.[0]?.id === "call-live-1");
  assert.ok(call, "assistant tool call 必须落历史");
  const canceled = history.find((message) => message.role === "tool" && message.toolCallId === "call-live-1");
  assert.ok(canceled, "取消的 tool 结果必须落历史");
  assert.match(canceled?.text ?? "", /已取消/);
});
