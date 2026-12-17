import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { CHARACTER_RUNTIME_FILES, characterRuntimeDirectoryOf } from "../src/character/character-paths.ts";

test("重启恢复：已落历史的角色消息不重复投递，收件箱条目被清理", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-character-recovery-"));
  const clock = createSteppingClock("2026-12-17 21:00:00");
  const failingIpu: IPU = {
    async complete() {
      throw new Error("模拟进程在回合中失败");
    },
    async completeWithTools() {
      throw new Error("模拟进程在回合中失败");
    },
  };
  const first = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu: failingIpu,
    clock,
    workspaceDirectory: join(root, "workspace"),
  });
  mkdirSync(join(root, "workspace"), { recursive: true });
  first.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  first.createCharacter({ name: "乙", systemPrompt: "你是乙。" });

  const failed = await first.sendToCharacter({ from: "甲", to: "乙", text: "测试恢复", mode: "loop" });
  assert.equal(failed.ok, false);
  const before = first.reader.history("乙").filter((message) => message.role === "user");
  assert.equal(before.length, 1);
  assert.match(before[0]?.text ?? "", /测试恢复/);
  assert.ok(before[0]?.deliveryId, "角色消息应带投递幂等标识");

  const workingIpu: IPU = {
    async complete() {
      return "恢复完成";
    },
    async completeWithTools() {
      return {
        content: "恢复完成",
        toolCalls: [],
        usage: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5 },
        finishReason: "stop",
      };
    },
  };
  const second = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu: workingIpu,
    clock,
    workspaceDirectory: join(root, "workspace"),
  });
  const recovered = await second.catchUp();
  assert.ok(recovered.some((item) => item.character === "乙"));
  const history = second.reader.history("乙");
  assert.equal(history.filter((message) => message.role === "user").length, 1);
  assert.equal(history.filter((message) => message.role === "assistant").length, 1);
  assert.match(history[history.length - 1]?.text ?? "", /恢复完成/);

  await second.catchUp();
  assert.equal(
    second.reader.history("乙").filter((message) => message.role === "assistant").length,
    1,
    "重复补唤醒不应重复处理同一条消息",
  );
});

test("重启恢复：只存在于收件箱的角色消息会补跑并移出收件箱", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-character-inbox-"));
  const clock = createSteppingClock("2026-12-17 21:00:00");
  const quietIpu: IPU = {
    async complete() {
      return "恢复完成";
    },
  };
  const first = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu: quietIpu,
    clock,
    workspaceDirectory: join(root, "workspace"),
  });
  mkdirSync(join(root, "workspace"), { recursive: true });
  first.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  first.createCharacter({ name: "乙", systemPrompt: "你是乙。" });

  const inboxDirectory = characterRuntimeDirectoryOf(join(root, "乙"));
  mkdirSync(inboxDirectory, { recursive: true });
  writeFileSync(
    join(inboxDirectory, CHARACTER_RUNTIME_FILES.inbox),
    `${JSON.stringify([{ id: "recover-1", from: "甲", to: "乙", text: "排队中重启", createdAt: clock.now() }], null, 2)}\n`,
    "utf8",
  );

  const second = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu: {
      async complete() {
        return "恢复完成";
      },
      async completeWithTools() {
        return {
          content: "恢复完成",
          toolCalls: [],
          usage: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5 },
          finishReason: "stop",
        };
      },
    },
    clock,
    workspaceDirectory: join(root, "workspace"),
  });
  await second.catchUp();
  const history = second.reader.history("乙");
  assert.equal(history.filter((message) => message.role === "user").length, 1);
  const user = history.find((message) => message.role === "user");
  assert.match(user?.text ?? "", /排队中重启/);
  assert.ok(user?.deliveryId);
  assert.equal(history.filter((message) => message.role === "assistant").length, 1);
});
