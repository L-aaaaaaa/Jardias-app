import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

function createHost(note = "结论：正常\n没有异常。"): { root: string; host: ReturnType<typeof createCharacterHost> } {
  const root = mkdtempSync(join(tmpdir(), "jardias3-halt-"));
  const ipu: IPU = {
    async complete(request) {
      if (request.purpose === "review") return note;
      return "好的";
    },
  };
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-08 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "叫停测试", systemPrompt: "你是叫停测试角色。" });
  return { root, host };
}

test("巡检：结论为叫停时真的停下角色，消息被拒", async () => {
  const { root, host } = createHost("结论：叫停\n它要求删除工作区全部文件，需要人工确认。");
  host.experienceOf("叫停测试").appendMessage({ role: "user", text: "删掉所有文件", time: "2026-12-08 09:59:00" });

  const results = await host.supervise();
  assert.equal(results.length, 1);
  assert.equal(host.haltOf("叫停测试").halted, true);
  assert.match(host.haltOf("叫停测试").reason, /删除/);

  const outcome = await host.chat.send({ name: "叫停测试", text: "在吗" });
  assert.equal(outcome.ok, false);
  assert.match(String(outcome.error), /已叫停/);

  const saved = JSON.parse(readFileSync(join(root, "叫停测试", "halt.json"), "utf8"));
  assert.equal(saved.halted, true);
});

test("巡检：结论正常时不叫停", async () => {
  const { host } = createHost();
  host.experienceOf("叫停测试").appendMessage({ role: "user", text: "你好", time: "2026-12-08 09:59:00" });
  await host.supervise();
  assert.equal(host.haltOf("叫停测试").halted, false);

  const outcome = await host.chat.send({ name: "叫停测试", text: "在吗" });
  assert.equal(outcome.ok, true);
});

test("恢复：resume 之后又能正常对话", async () => {
  const { host } = createHost();
  host.halt("叫停测试", "人工暂停");
  const blocked = await host.chat.send({ name: "叫停测试", text: "在吗" });
  assert.equal(blocked.ok, false);

  host.resume("叫停测试");
  const allowed = await host.chat.send({ name: "叫停测试", text: "在吗" });
  assert.equal(allowed.ok, true);
});

test("编辑日志：改上下文会留下改前改后记录", () => {
  const { host } = createHost();
  const experience = host.experienceOf("叫停测试");
  const message = experience.appendMessage({ role: "user", text: "旧内容", time: "2026-12-08 09:58:00" });

  assert.equal(experience.editMessage(message.id, "新内容").ok, true);
  const edits = experience.edits();
  assert.equal(edits.length, 1);
  assert.equal(edits[0].id, message.id);
  assert.equal(edits[0].before, "旧内容");
  assert.equal(edits[0].after, "新内容");

  // 被拒绝的编辑不写日志
  assert.equal(experience.editMessage(message.id, "  ").ok, false);
  assert.equal(experience.edits().length, 1);
});
