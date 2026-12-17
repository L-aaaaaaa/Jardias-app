import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HistoryMessage, HistoryToolCall, MessageRole } from "../src/data-shape/message.ts";
import {
  buildWatchdogMessages,
  findDanglingToolCalls,
  WATCHDOG_NUDGE,
  WATCHDOG_TOOL_RESULT,
} from "../src/server/watchdog.ts";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { parseStoredMessages } from "../src/experience/history-store.ts";

const time = "2026-12-11 10:00:00";
let nextId = 0;

function message(role: MessageRole, extra: Partial<HistoryMessage> = {}): HistoryMessage {
  nextId += 1;
  return { id: nextId, role, text: "", time, ...extra };
}

function call(id: string, name = "read_file"): HistoryToolCall {
  return { id, name, arguments: "{}" };
}

test("末尾 assistant.toolCalls 没有 tool 结果：判定为悬空", () => {
  const history = [
    message("user", { text: "看一下文件" }),
    message("assistant", { toolCalls: [call("call-1")] }),
  ];
  const dangling = findDanglingToolCalls(history);
  assert.ok(dangling);
  assert.equal(dangling.assistantIndex, 1);
  assert.deepEqual(dangling.calls.map((item) => item.id), ["call-1"]);
});

test("tool 结果回来了：不再判定悬空", () => {
  const history = [
    message("assistant", { toolCalls: [call("call-1")] }),
    message("tool", { toolCallId: "call-1", toolName: "read_file", text: "ok" }),
  ];
  assert.equal(findDanglingToolCalls(history), null);
});

test("后面已有 assistant 回复：旧 toolCalls 不再修", () => {
  const history = [
    message("assistant", { toolCalls: [call("call-1")] }),
    message("tool", { toolCallId: "call-1", toolName: "read_file", text: "ok" }),
    message("assistant", { text: "完成了" }),
  ];
  assert.equal(findDanglingToolCalls(history), null);
});

test("并行调用只回了一半：只补缺的那一条", () => {
  const history = [
    message("assistant", { toolCalls: [call("call-1"), call("call-2", "write_file")] }),
    message("tool", { toolCallId: "call-1", toolName: "read_file", text: "ok" }),
  ];
  const dangling = findDanglingToolCalls(history);
  assert.ok(dangling);
  assert.deepEqual(dangling.calls.map((item) => item.id), ["call-2"]);
});

test("toolCalls 后面出现 user：这是新回合，不插 tool 结果", () => {
  const history = [
    message("assistant", { toolCalls: [call("call-1")] }),
    message("user", { text: "继续" }),
  ];
  assert.equal(findDanglingToolCalls(history), null);
});

test("修复消息：先补 tool 结果，最后放隐藏 user 提示", () => {
  const dangling = findDanglingToolCalls([
    message("assistant", { toolCalls: [call("call-1"), call("call-2", "write_file")] }),
  ]);
  assert.ok(dangling);
  const messages = buildWatchdogMessages(dangling, time);
  assert.equal(messages.length, 3);
  assert.equal(messages[0].role, "tool");
  assert.equal(messages[0].toolCallId, "call-1");
  assert.equal(messages[0].toolName, "read_file");
  assert.equal(messages[0].text, WATCHDOG_TOOL_RESULT);
  assert.equal(messages[1].role, "tool");
  assert.equal(messages[1].toolCallId, "call-2");
  assert.equal(messages[1].text, WATCHDOG_TOOL_RESULT);
  assert.equal(messages[2].role, "user");
  assert.equal(messages[2].hidden, true);
  assert.equal(messages[2].text, WATCHDOG_NUDGE);
});

test("没有 toolCalls 或空历史：不修", () => {
  assert.equal(findDanglingToolCalls([]), null);
  assert.equal(findDanglingToolCalls([message("assistant", { text: "普通回复" })]), null);
  assert.equal(findDanglingToolCalls([message("user", { text: "你好" })]), null);
});

test("host.watchdog：给真实角色补 tool 结果并放 nudge", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-watchdog-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-11 10:00:00"),
    workspaceDirectory: workspace,
  });
  host.createCharacter({ name: "卡死角色", systemPrompt: "你是卡死角色。" });
  writeFileSync(
    join(root, "characters", "卡死角色", "history.json"),
    `${JSON.stringify([
      {
        role: "assistant",
        content: "",
        time: "2026-12-11 09:59:00",
        tool_calls: [
          { id: "call-1", type: "function", function: { name: "read_file", arguments: "{}" } },
        ],
      },
    ], null, 2)}\n`,
    "utf8",
  );

  const reports = await host.watchdog();
  assert.equal(reports.length, 1);
  assert.deepEqual(reports[0].calls, ["read_file"]);

  const history = parseStoredMessages(
    readFileSync(join(root, "characters", "卡死角色", "history.json"), "utf8"),
  );
  const toolMessage = history.find((item) => item.role === "tool" && item.toolCallId === "call-1");
  assert.ok(toolMessage);
  assert.equal(toolMessage.toolName, "read_file");
  assert.match(toolMessage.text, /没有返回结果/);
  const nudge = history.find((item) => item.role === "user" && item.hidden === true);
  assert.ok(nudge);
  assert.match(nudge.text, /停在工具调用上/);
});

test("host.watchdog：有 pending 审批时不误修", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-watchdog-approval-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-11 10:00:00"),
    workspaceDirectory: workspace,
  });
  host.createCharacter({ name: "审批角色", systemPrompt: "你是审批角色。" });
  await host.tools.invoke("审批角色", "write_file", { path: "a.txt", content: "x" });
  assert.equal(host.approvals.list("pending").length, 1);
  writeFileSync(
    join(root, "characters", "审批角色", "history.json"),
    `${JSON.stringify([
      {
        role: "assistant",
        content: "",
        time: "2026-12-11 09:59:00",
        tool_calls: [
          { id: "call-1", type: "function", function: { name: "write_file", arguments: "{}" } },
        ],
      },
    ], null, 2)}\n`,
    "utf8",
  );

  const reports = await host.watchdog();
  assert.equal(reports.length, 0);
  const history = parseStoredMessages(
    readFileSync(join(root, "characters", "审批角色", "history.json"), "utf8"),
  );
  assert.equal(history.filter((item) => item.role === "tool").length, 0);
});
