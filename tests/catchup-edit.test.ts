import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

function createHost(ipu = createFakeIPU(["补上的回复"])) {
  const root = mkdtempSync(join(tmpdir(), "jardias3-catchup-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: { ...DEFAULT_POLICY, compressionRatio: 1 },
    ipu,
    clock: createSteppingClock("2026-12-08 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "补唤醒测试", systemPrompt: "你是补唤醒测试角色。" });
  return { root, host };
}

test("启动补唤醒：最后一条是用户消息的角色会被补答一轮", async () => {
  const { host } = createHost();
  const experience = host.experienceOf("补唤醒测试");
  experience.appendMessage({ role: "user", text: "在吗？", time: "2026-12-08 09:59:00" });

  const results = await host.catchUp();
  assert.equal(results.length, 1);
  assert.equal(results[0].character, "补唤醒测试");
  assert.equal(results[0].reply, "补上的回复");

  const history = experience.history();
  assert.equal(history.length, 2);
  assert.equal(history[1].role, "assistant");
});

test("启动补唤醒：已经答过的角色不会重复补答", async () => {
  const { host } = createHost();
  const experience = host.experienceOf("补唤醒测试");
  experience.appendMessage({ role: "user", text: "早", time: "2026-12-08 09:58:00" });
  experience.appendMessage({ role: "assistant", text: "早上好", time: "2026-12-08 09:58:01" });

  const results = await host.catchUp();
  assert.equal(results.length, 0);
  assert.equal(experience.history().length, 2);
});

test("用户编辑上下文：改一条原文消息，视图同步", () => {
  const { host } = createHost();
  const experience = host.experienceOf("补唤醒测试");
  const message = experience.appendMessage({ role: "user", text: "原来写错了", time: "2026-12-08 09:57:00" });

  const outcome = experience.editMessage(message.id, "改成了对的");
  assert.equal(outcome.ok, true);

  const markdown = experience.persist({ systemPrompt: "你是补唤醒测试角色。", userMessage: null });
  assert.match(markdown, /改成了对的/);
  assert.doesNotMatch(markdown, /原来写错了/);
});

test("用户编辑上下文：空内容被拒", () => {
  const { host } = createHost();
  const experience = host.experienceOf("补唤醒测试");
  const message = experience.appendMessage({ role: "user", text: "有内容", time: "2026-12-08 09:56:00" });
  const outcome = experience.editMessage(message.id, "   ");
  assert.equal(outcome.ok, false);
  assert.match(outcome.error ?? "", /不能改成空/);
});

test("用户编辑上下文：已被摘要覆盖的消息拒绝编辑", async () => {
  const { host } = createHost();
  const experience = host.experienceOf("补唤醒测试");
  experience.appendMessage({ role: "user", text: "第一段", time: "2026-12-08 09:50:00" });
  experience.appendMessage({ role: "assistant", text: "收到", time: "2026-12-08 09:50:01" });

  const archived = await experience.archiveHistory({
    timeRanges: [["2026-12-08 09:49:00", "2026-12-08 09:51:00"]],
  });
  assert.equal(archived.ok, true);

  const history = experience.history();
  const outcome = experience.editMessage(history[0].id, "试图改已归档的");
  assert.equal(outcome.ok, false);
  assert.match(outcome.error ?? "", /已被摘要覆盖/);
});



