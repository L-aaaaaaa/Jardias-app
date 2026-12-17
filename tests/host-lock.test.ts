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

test("角色级串行：同一角色并发进入第二个 turn 被拒绝", async () => {
  const fixture = createFixture();
  const first = fixture.host.chat.send({ name: CHARACTER, text: "第一条" });
  const second = await fixture.host.chat.send({ name: CHARACTER, text: "第二条" });
  assert.equal(second.ok, false);
  assert.match(second.error ?? "", /正在处理中/);
  const firstResult = await first;
  assert.equal(firstResult.ok, true);
});

test("角色级串行：前一个 turn 结束后可以再次进入", async () => {
  const fixture = createFixture();
  const first = await fixture.host.chat.send({ name: CHARACTER, text: "第一条" });
  assert.equal(first.ok, true);
  const second = await fixture.host.chat.send({ name: CHARACTER, text: "第二条" });
  assert.equal(second.ok, true);
});
