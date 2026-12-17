import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { startViewerServer } from "../src/server/server.ts";

test("删除角色后同名重建，不复活旧历史", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-delete-"));
  const characters = join(root, "characters");
  mkdirSync(characters, { recursive: true });
  const host = createCharacterHost({
    rootDirectory: characters,
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 16:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "同名角色", systemPrompt: "你是同名角色。" });
  await host.chat.send({ name: "同名角色", text: "记住旧内容" });
  assert.equal(host.reader.history("同名角色").length, 2);

  const server = await startViewerServer({
    reader: host.reader,
    port: 0,
    deleteCharacter: (name) => {
      host.forgetCharacter(name);
      const target = join(characters, name);
      if (!existsSync(target)) return { ok: false, error: "角色不存在" };
      rmSync(target, { recursive: true, force: true });
      return { ok: true };
    },
  });
  try {
    const deleted = await fetch(`${server.url}/api/characters/${encodeURIComponent("同名角色")}`, { method: "DELETE" });
    assert.equal(deleted.status, 200);
    assert.equal(existsSync(join(characters, "同名角色")), false);

    host.createCharacter({ name: "同名角色", systemPrompt: "你是新的同名角色。" });
    assert.equal(host.reader.history("同名角色").length, 0, "同名重建后历史必须为空");

    await host.chat.send({ name: "同名角色", text: "新内容" });
    const history = host.reader.history("同名角色");
    assert.equal(history.length, 2);
    assert.equal(history[0].text, "新内容");
    assert.ok(!history.some((message) => message.text.includes("旧内容")), "旧内容不应复活");
  } finally {
    await server.close();
  }
});
