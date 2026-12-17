import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

test("回合日志：重启后把未完成回合的工具调用/结果补回历史，并标记取消", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-turn-journal-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-13 00:10:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const directory = join(root, "甲");
  const journal = [
    JSON.stringify({ type: "turn/start", at: "2026-12-13 00:09:00", turnId: "turn-1", userText: "写文件" }),
    JSON.stringify({ type: "tool/call", at: "2026-12-13 00:09:01", turnId: "turn-1", id: "call-1", name: "write_file", arguments: "{}" }),
    JSON.stringify({ type: "tool/result", at: "2026-12-13 00:09:02", turnId: "turn-1", id: "call-1", name: "write_file", text: "已写入" }),
    JSON.stringify({ type: "tool/call", at: "2026-12-13 00:09:03", turnId: "turn-1", id: "call-2", name: "execute_command", arguments: "{}" }),
  ].join("\n");
  writeFileSync(join(directory, ".turn-journal.jsonl"), `${journal}\n`, "utf8");

  await host.watchdog();
  const history = host.experienceOf("甲").history();
  assert.ok(history.some((message) => message.role === "assistant" && message.toolCalls?.some((call) => call.id === "call-1")));
  assert.ok(history.some((message) => message.role === "tool" && message.toolCallId === "call-1" && message.text === "已写入"));
  assert.ok(history.some((message) => message.role === "tool" && message.toolCallId === "call-2" && message.text.includes("已取消")));
  assert.ok(history.some((message) => message.hidden === true && message.text.includes("回合恢复")));
  assert.equal(existsSync(join(directory, ".turn-journal.jsonl")), false);
});
