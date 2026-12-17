import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { readCharacterConfig } from "../src/character/config-store.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

function createHost() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-identity-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 09:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  return { root, host };
}

test("身份落盘：建角色写 config.json，reader 能列出头衔", () => {
  const { root, host } = createHost();
  host.createCharacter({ name: "甲", title: "哲学家", traits: "理性", systemPrompt: "你是甲。" });

  const directory = join(root, "characters", "甲");
  assert.ok(existsSync(join(directory, "config.json")), "应该写 config.json");
  const config = readCharacterConfig(directory);
  assert.ok(config);
  assert.equal(config.identity.system_prompt, "你是甲。");
  assert.equal(config.identity.title, "哲学家");
  assert.equal(config.identity.traits, "理性");
  assert.match(config.identity.birth_time ?? "", /^2026-12-08 09:00:0\d$/);

  const summary = host.reader.list().find((character) => character.name === "甲");
  assert.equal(summary?.title, "哲学家");
});

test("块 3 状态从 config 重建：角色列表带「名字: 头衔」", () => {
  const { root, host } = createHost();
  host.createCharacter({ name: "甲", title: "哲学家", systemPrompt: "你是甲。" });
  host.createCharacter({ name: "乙", systemPrompt: "你是乙。" });

  const markdown = readFileSync(join(root, "characters", "乙", "experience.md"), "utf8");
  assert.match(markdown, /\*\*角色列表\*\*：/);
  assert.match(markdown, /可用角色：/);
  assert.match(markdown, /  甲: 哲学家\n/);
});

test("update_identity 写回 config，并重建块 0", async () => {
  const { root, host } = createHost();
  host.createCharacter({ name: "丙", title: "观察者", systemPrompt: "你是丙。" });
  host.createCharacter({ name: "丁", title: "记录者", systemPrompt: "你是丁。" });

  const outcome = await host.tools.invoke("丙", "update_identity", { system_prompt: "你是全新的丙，只回答数字。" });
  assert.equal(outcome.ok, true, outcome.text);

  const config = readCharacterConfig(join(root, "characters", "丙"));
  assert.equal(config?.identity.system_prompt, "你是全新的丙，只回答数字。");
  assert.equal(config?.identity.title, "观察者", "改身份不应丢头衔");

  const markdown = readFileSync(join(root, "characters", "丙", "experience.md"), "utf8");
  assert.match(markdown, /你是全新的丙，只回答数字。/);
  assert.match(markdown, /  丁: 记录者/, "重建后的角色列表应包含其他角色头衔");
  assert.match(markdown, /## 引擎/);
  assert.match(markdown, /## 运行环境/);
});
