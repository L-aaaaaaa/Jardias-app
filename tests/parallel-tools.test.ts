import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

function createHost(ipu: IPU) {
  const root = mkdtempSync(join(tmpdir(), "jardias3-parallel-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-08 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "并行测试", systemPrompt: "你是并行测试角色。" });
  mkdirSync(join(root, "workspace"), { recursive: true });
  writeFileSync(join(root, "workspace", "a.txt"), "青鸟计划\n", "utf8");
  return { root, host };
}

test("并行：同一轮两个只读工具调用都执行，结果按声明顺序进历史", async () => {
  let round = 0;
  const ipu: IPU = {
    async complete() {
      return "读完了。";
    },
    async completeWithTools() {
      round += 1;
      if (round === 1) {
        return {
          content: "",
          toolCalls: [
            { id: "c1", name: "read_file", arguments: '{"path":"a.txt"}' },
            { id: "c2", name: "get_file_metadata", arguments: '{"path":"a.txt"}' },
          ],
        };
      }
      return { content: "读完了。", toolCalls: [] };
    },
  };
  const { host } = createHost(ipu);
  const outcome = await host.chat.send({ name: "并行测试", text: "看看 a.txt" });
  assert.equal(outcome.ok, true);

  const history = host.experienceOf("并行测试").history();
  const toolMessages = history.filter((message) => message.role === "tool");
  assert.equal(toolMessages.length, 2);
  assert.equal(toolMessages[0].toolName, "read_file");
  assert.equal(toolMessages[1].toolName, "get_file_metadata");
  assert.match(toolMessages[0].text, /青鸟计划/);

  const markdown = host.reader.experience("并行测试").markdown;
  assert.match(markdown, /\[tool_calls\][\s\S]*read_file[\s\S]*get_file_metadata/);
});

test("并行：写操作不走并行，仍按声明顺序执行", async () => {
  let round = 0;
  const ipu: IPU = {
    async complete() {
      return "写完了。";
    },
    async completeWithTools() {
      round += 1;
      if (round === 1) {
        return {
          content: "",
          toolCalls: [
            { id: "w1", name: "write_file", arguments: '{"path":"b.txt","content":"一"}' },
            { id: "w2", name: "write_file", arguments: '{"path":"c.txt","content":"二"}' },
          ],
        };
      }
      return { content: "写完了。", toolCalls: [] };
    },
  };
  const { host } = createHost(ipu);
  const outcome = await host.chat.send({ name: "并行测试", text: "写两个文件" });
  assert.equal(outcome.ok, true);

  const history = host.experienceOf("并行测试").history();
  const toolMessages = history.filter((message) => message.role === "tool");
  assert.equal(toolMessages.length, 2);
  assert.match(toolMessages[0].text, /已提交审批/);
  assert.match(toolMessages[1].text, /已提交审批/);
  assert.equal(host.approvals.list("pending").length, 2);
});

test("建角色：返回头衔、特质与引擎，并写进块 0", async () => {
  const ipu: IPU = { async complete() { return "好"; } };
  const { host } = createHost(ipu);
  const outcome = await host.tools.invoke("并行测试", "create_character", {
    name: "技术领航员",
    system_prompt: "你是系统的技术领航员。",
    title: "技术领航员",
    traits: "精确、严谨",
  });
  assert.equal(outcome.ok, true);
  assert.match(outcome.text, /^\[OK\] 角色 技术领航员 已创建/);
  assert.match(outcome.text, /头衔: 技术领航员/);
  assert.match(outcome.text, /特质: 精确、严谨/);
  assert.match(outcome.text, /引擎: .+\/.+/);

  const markdown = host.reader.experience("技术领航员").markdown;
  assert.match(markdown, /你的角色定位: 技术领航员/);
  assert.match(markdown, /关于你: 精确、严谨/);
});

