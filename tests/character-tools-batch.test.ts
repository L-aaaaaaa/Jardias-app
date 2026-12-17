import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

function createHost(ipu: IPU, maxToolCallsPerTurn?: number) {
  const root = mkdtempSync(join(tmpdir(), "jardias3-character-batch-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-17 21:00:00"),
    workspaceDirectory: join(root, "workspace"),
    ...(maxToolCallsPerTurn === undefined ? {} : { maxToolCallsPerTurn }),
  });
  mkdirSync(join(root, "workspace"), { recursive: true });
  return host;
}

const quietIpu: IPU = {
  async complete() {
    return "收到";
  },
};

test("create_character：数组一次创建多个角色，仍兼容单条入参", async () => {
  const host = createHost(quietIpu);
  host.createCharacter({ name: "创建者", systemPrompt: "你是创建者。" });

  const batch = await host.tools.invoke("创建者", "create_character", {
    characters: [
      { name: "林深", system_prompt: "你是林深。", title: "玩家", traits: "冷静" },
      { name: "白露", system_prompt: "你是白露。" },
    ],
  });
  assert.equal(batch.ok, true);
  assert.match(batch.text, /角色 林深 已创建/);
  assert.match(batch.text, /头衔: 玩家/);
  assert.match(batch.text, /角色 白露 已创建/);
  assert.equal(host.reader.list().some((item) => item.name === "林深"), true);
  assert.equal(host.reader.list().some((item) => item.name === "白露"), true);

  const single = await host.tools.invoke("创建者", "create_character", {
    name: "铁柱",
    system_prompt: "你是铁柱。",
    title: "玩家",
  });
  assert.equal(single.ok, true);
  assert.match(single.text, /^\[OK\] 角色 铁柱 已创建/);
  assert.equal(host.reader.list().some((item) => item.name === "铁柱"), true);
});

test("create_character：数组任一项不合法时不创建任何角色", async () => {
  const host = createHost(quietIpu);
  host.createCharacter({ name: "创建者", systemPrompt: "你是创建者。" });

  const outcome = await host.tools.invoke("创建者", "create_character", {
    characters: [
      { name: "甲", system_prompt: "你是甲。" },
      { name: "乙" },
    ],
  });
  assert.equal(outcome.ok, false);
  assert.match(outcome.text, /characters\[1\].*system_prompt/);
  assert.equal(host.reader.list().some((item) => item.name === "甲"), false);
  assert.equal(host.reader.list().some((item) => item.name === "乙"), false);

  const mixed = await host.tools.invoke("创建者", "create_character", {
    name: "甲",
    system_prompt: "你是甲。",
    characters: [{ name: "乙", system_prompt: "你是乙。" }],
  });
  assert.equal(mixed.ok, false);
  assert.match(mixed.text, /二选一/);
});

test("send_to_character：messages 数组按顺序发送并返回全部回复", async () => {
  const host = createHost(quietIpu);
  host.createCharacter({ name: "法官", systemPrompt: "你是法官。" });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  host.createCharacter({ name: "乙", systemPrompt: "你是乙。" });

  const outcome = await host.tools.invoke("法官", "send_to_character", {
    messages: [
      { target: "甲", message: "第一条" },
      { target: "乙", message: "第二条" },
    ],
  });
  assert.equal(outcome.ok, true);
  assert.match(outcome.text, /\[1\/2\] 甲[\s\S]*\[来自 甲 的回复\][\s\S]*收到/);
  assert.match(outcome.text, /\[2\/2\] 乙[\s\S]*\[来自 乙 的回复\][\s\S]*收到/);
  assert.match(host.experienceOf("甲").history()[0]?.text ?? "", /第一条/);
  assert.match(host.experienceOf("乙").history()[0]?.text ?? "", /第二条/);

  const single = await host.tools.invoke("法官", "send_to_character", {
    target: "甲",
    message: "单条消息",
  });
  assert.equal(single.ok, true);
  assert.match(single.text, /^🔔 甲 无法看到你的普通回复/);
});

test("send_to_character：targets + message 可以把同一内容群发给多个角色", async () => {
  const host = createHost(quietIpu);
  host.createCharacter({ name: "法官", systemPrompt: "你是法官。" });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  host.createCharacter({ name: "乙", systemPrompt: "你是乙。" });
  host.createCharacter({ name: "丙", systemPrompt: "你是丙。" });

  const outcome = await host.tools.invoke("法官", "send_to_character", {
    targets: ["甲", "乙", "丙"],
    message: "同一份通知",
  });
  assert.equal(outcome.ok, true);
  assert.match(outcome.text, /\[1\/3\] 甲[\s\S]*\[来自 甲 的回复\]/);
  assert.match(outcome.text, /\[3\/3\] 丙[\s\S]*\[来自 丙 的回复\]/);
  for (const name of ["甲", "乙", "丙"]) {
    assert.match(host.experienceOf(name).history()[0]?.text ?? "", /同一份通知/);
  }
});

test("send_to_character：批量含非法项时不发送任何消息", async () => {
  const host = createHost(quietIpu);
  host.createCharacter({ name: "法官", systemPrompt: "你是法官。" });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });

  const outcome = await host.tools.invoke("法官", "send_to_character", {
    messages: [
      { target: "甲", message: "第一条" },
      { target: "甲" },
    ],
  });
  assert.equal(outcome.ok, false);
  assert.match(outcome.text, /messages\[1\].*message/);
  assert.equal(host.experienceOf("甲").history().length, 0);

  const mixed = await host.tools.invoke("法官", "send_to_character", {
    target: "甲",
    message: "单条",
    messages: [{ target: "甲", message: "批量" }],
  });
  assert.equal(mixed.ok, false);
  assert.match(mixed.text, /混用/);

  const targetsWithoutMessage = await host.tools.invoke("法官", "send_to_character", {
    targets: ["甲"],
  });
  assert.equal(targetsWithoutMessage.ok, false);
  assert.match(targetsWithoutMessage.text, /message/);

  const targetsAndTarget = await host.tools.invoke("法官", "send_to_character", {
    target: "甲",
    targets: ["甲"],
    message: "二选一",
  });
  assert.equal(targetsAndTarget.ok, false);
  assert.match(targetsAndTarget.text, /二选一/);
});

test("chat 路径按宿主配置执行单轮工具调用上限，不再退回默认的 20", async () => {
  let rounds = 0;
  const ipu: IPU = {
    async complete() {
      return "结束";
    },
    async completeWithTools() {
      rounds += 1;
      if (rounds <= 5) {
        return {
          content: "",
          toolCalls: [{ id: `c${rounds}`, name: "list_characters", arguments: "{}" }],
        };
      }
      return { content: "结束", toolCalls: [] };
    },
  };
  const host = createHost(ipu, 3);
  host.createCharacter({ name: "限流测试", systemPrompt: "你是限流测试角色。" });

  const outcome = await host.chat.send({ name: "限流测试", text: "请多列几次角色" });
  assert.equal(outcome.ok, true);
  const toolMessages = host.experienceOf("限流测试").history().filter((message) => message.role === "tool");
  assert.equal(toolMessages.length, 3);
});

test("send_to_character：loop 模式由 B 显式回复，回复后继续且不阻塞 A", async () => {
  let calls = 0;
  let releaseLoop: (() => void) | undefined;
  const loopGate = new Promise<void>((resolve) => {
    releaseLoop = resolve;
  });
  const ipu: IPU = {
    async complete() {
      return "fallback";
    },
    async completeWithTools(request) {
      calls += 1;
      if (calls === 1) {
        return {
          content: "",
          toolCalls: [{
            id: "reply-1",
            name: "send_to_character",
            arguments: JSON.stringify({ target: "法官", message: "收到，我先去办" }),
          }],
          usage: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5 },
        };
      }
      await loopGate;
      return {
        content: "后续工作完成",
        toolCalls: [],
        usage: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5 },
        finishReason: "stop",
      };
    },
  };
  const host = createHost(ipu);
  host.createCharacter({ name: "法官", systemPrompt: "你是法官。" });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });

  const pending = host.tools.invoke("法官", "send_to_character", {
    target: "甲",
    message: "回复后继续",
    mode: "loop",
  });
  const first = await Promise.race([
    pending,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 500)),
  ]);
  releaseLoop?.();
  const final = await pending;
  assert.ok(first !== null, "A 的 send_to_character 不应等待 B 的后续循环结束");
  assert.equal(final.ok, true);
  assert.match(final.text, /收到，我先去办/);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.ok(calls >= 2, "B 应在显式回复后继续自己的循环");
});

test("send_to_character：reply 模式只回复一次，不开启独立循环", async () => {
  let calls = 0;
  const ipu: IPU = {
    async complete() {
      return "fallback";
    },
    async completeWithTools(request) {
      calls += 1;
      return {
        content: "只回复这一次",
        toolCalls: [],
        usage: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5 },
        finishReason: "stop",
      };
    },
  };
  const host = createHost(ipu);
  host.createCharacter({ name: "法官", systemPrompt: "你是法官。" });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });

  const reply = await host.tools.invoke("法官", "send_to_character", {
    target: "甲",
    message: "只回复",
  });
  assert.equal(reply.ok, true);
  assert.match(reply.text, /只回复这一次/);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(calls, 1);
});

test("loop 模式里的工具调用仍在 open turn 内，可以正常走审批并写入文件", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-loop-approval-"));
  let calls = 0;
  const ipu: IPU = {
    async complete() {
      return "fallback";
    },
    async completeWithTools() {
      calls += 1;
      if (calls === 1) {
        return {
          content: "",
          toolCalls: [{
            id: "reply-1",
            name: "send_to_character",
            arguments: JSON.stringify({ target: "甲", message: "收到" }),
          }],
          usage: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5 },
        };
      }
      if (calls === 2) {
        return {
          content: "",
          toolCalls: [{
            id: "write-1",
            name: "write_file",
            arguments: JSON.stringify({ path: "loop-write.txt", content: "loop-ok" }),
          }],
          usage: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5 },
        };
      }
      return {
        content: "写入完成",
        toolCalls: [],
        usage: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5 },
        finishReason: "stop",
      };
    },
  };
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-17 21:00:00"),
    workspaceDirectory: join(root, "workspace"),
    requireOpenTurnForApproval: true,
    delegatedApproval: true,
  });
  mkdirSync(join(root, "workspace"), { recursive: true });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  host.createCharacter({ name: "乙", systemPrompt: "你是乙。" });

  const sent = await host.tools.invoke("甲", "send_to_character", {
    target: "乙",
    message: "回复后写文件",
    mode: "loop",
  });
  assert.equal(sent.ok, true);
  const deadline = Date.now() + 1000;
  while (calls < 3 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(readFileSync(join(root, "workspace", "loop-write.txt"), "utf8"), "loop-ok");
});
