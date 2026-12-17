import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

const TOOL_REPLY = '```tool\n{"name":"update_state","arguments":{"text":"- 正在测试工具记录"}}\n```';

function createHost(replies: string[]) {
  const root = mkdtempSync(join(tmpdir(), "jardias3-history-"));
  let index = 0;
  const ipu: IPU = {
    async complete() {
      return "好的。";
    },
    async completeWithTools() {
      const reply = replies[Math.min(index, replies.length - 1)];
      index += 1;
      if (index === 1) {
        return { content: "", toolCalls: [{ id: "call-1", name: "update_state", arguments: '{"text":"- 正在测试工具记录"}' }] };
      }
      return { content: reply, toolCalls: [] };
    },
  };
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-08 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "历史格式", systemPrompt: "你是历史格式测试角色。" });
  return { root, host };
}

test("history.json 用 content 字段，工具调用与结果各成一条", async () => {
  const { root, host } = createHost(["记录完成。"]);
  const outcome = await host.chat.send({ name: "历史格式", text: "开始记录" });
  assert.equal(outcome.ok, true);

  const stored = JSON.parse(readFileSync(join(root, "历史格式", "history.json"), "utf8")) as Array<Record<string, unknown>>;
  const roles = stored.map((message) => message.role);
  assert.deepEqual(roles, ["user", "assistant", "tool", "assistant"]);
  assert.equal(stored[0].content, "开始记录");
  assert.equal(stored[0].text, undefined, "落盘不再写 text 字段");
  assert.ok(Array.isArray(stored[1].tool_calls));
  assert.equal(stored[2].name, "update_state");
  assert.equal(typeof stored[2].tool_call_id, "string");
});

test("块 2 原文区渲染 [tool_calls] 与 tool(名字) 两种行", async () => {
  const { host } = createHost(["记录完成。"]);
  await host.chat.send({ name: "历史格式", text: "开始记录" });
  const markdown = host.reader.experience("历史格式").markdown;
  assert.match(markdown, /\[tool_calls\]/);
  assert.match(markdown, /update_state\(\{"text":"- 正在测试工具记录"\}\)/);
  assert.match(markdown, /### \[[^\]]+\] tool\(update_state\)/);
  assert.match(markdown, /\[tool_call: update_state\]/);
});

test("时策触发：system_trigger 进历史但不进文档", async () => {
  const { root, host } = createHost(["好的。"]);
  host.scheduler.add({
    characterName: "历史格式",
    label: "提醒喝水",
    timestamps: ["2026-12-08 10:00:01"],
  });
  await host.scheduler.tick("2026-12-08 10:00:02");

  const stored = JSON.parse(readFileSync(join(root, "历史格式", "history.json"), "utf8")) as Array<Record<string, unknown>>;
  const trigger = stored.find((message) => message.role === "system_trigger");
  assert.ok(trigger, "历史里应有 system_trigger");
  assert.match(String(trigger.content), /^\[时策任务 \| 第 1\/1 个 \| 延迟 1s \| 剩余 0\]/);

  const markdown = host.reader.experience("历史格式").markdown;
  assert.doesNotMatch(markdown, /system_trigger/, "文档里不应出现 system_trigger 字样");
  assert.match(markdown, /【时策任务触发/, "文档里仍是用户视角的触发文本");
});
