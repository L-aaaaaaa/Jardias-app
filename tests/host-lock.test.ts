import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { seedExperienceDocument } from "../src/experience/seed.ts";

const CHARACTER = "20261208-锁测试";

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-lock-"));
  const directory = join(root, CHARACTER);
  mkdirSync(directory, { recursive: true });
  seedExperienceDocument(directory, "你是锁测试角色。");
  writeFileSync(join(directory, "history.json"), "[]", "utf8");
  const slowIPU: IPU = {
    async complete() {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return "慢回复";
    },
  };
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu: slowIPU,
    clock: createSteppingClock("2026-12-08 09:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  return { root, host };
}

test("角色级串行：同一角色并发唤醒进入队列，按顺序处理", async () => {
  const fixture = createFixture();
  const first = fixture.host.chat.send({ name: CHARACTER, text: "第一条" });
  const second = fixture.host.chat.send({ name: CHARACTER, text: "第二条" });
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(firstResult.ok, true);
  assert.equal(secondResult.ok, true);
  const userTexts = fixture.host.reader.history(CHARACTER)
    .filter((message) => message.role === "user")
    .map((message) => message.text);
  assert.deepEqual(userTexts.slice(-2), ["第一条", "第二条"]);
});

test("角色级串行：前一个 turn 结束后可以再次进入", async () => {
  const fixture = createFixture();
  const first = await fixture.host.chat.send({ name: CHARACTER, text: "第一条" });
  assert.equal(first.ok, true);
  const second = await fixture.host.chat.send({ name: CHARACTER, text: "第二条" });
  assert.equal(second.ok, true);
});
