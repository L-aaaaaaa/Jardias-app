import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

function slowIPU(): IPU {
  return {
    async complete() {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return "知道了";
    },
  };
}

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-cross-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: slowIPU(),
    clock: createSteppingClock("2026-12-08 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  host.createCharacter({ name: "乙", systemPrompt: "你是乙。" });
  return { root, host };
}

test("跨角色投递：对方正忙时等待，而不是直接失败", async () => {
  const { host } = createFixture();

  // 先让乙忙起来（不 await，模拟正在跑的一轮）
  const busyTurn = host.chat.send({ name: "乙", text: "先跑一轮长任务" });
  await new Promise((resolve) => setTimeout(resolve, 50));

  const delivered = await host.sendToCharacter({ from: "甲", to: "乙", text: "在吗？" });
  const first = await busyTurn;

  assert.equal(first.ok, true);
  assert.equal(delivered.ok, true, delivered.error);
  assert.ok(String(delivered.reply ?? "").length > 0);

  const history = host.reader.history("乙");
  const userMessages = history.filter((message) => message.role === "user").map((message) => message.text);
  assert.ok(userMessages.some((text) => text.includes("先跑一轮长任务")));
  assert.ok(userMessages.some((text) => text.includes("[来自 甲 的消息]\n在吗？")));
});

test("跨角色回复：接收方吐出工具标记时清理后再入库", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-clean-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const ipu: IPU = {
    async complete() {
      return "明白了。\n<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name=\"get_directory_tree\">";
    },
  };
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-08 18:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  host.createCharacter({ name: "乙", systemPrompt: "你是乙。" });
  const delivered = await host.sendToCharacter({ from: "甲", to: "乙", text: "在吗？" });
  assert.equal(delivered.ok, true, delivered.error);
  assert.equal(delivered.reply, "明白了。");
  const reply = host.reader.history("乙").at(-1)?.text ?? "";
  assert.equal(reply, "明白了。");
  assert.doesNotMatch(reply, /DSML/);
});
