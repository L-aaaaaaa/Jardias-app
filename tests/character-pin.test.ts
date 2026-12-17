import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { readPinned, writePinned } from "../src/character/pinned-store.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { startViewerServer } from "../src/server/server.ts";

test("置顶与删除角色：置顶排序、删除目录与任务清理", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-pin-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 15:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  host.createCharacter({ name: "乙", systemPrompt: "你是乙。" });
  writePinned(join(root, "characters"), ["乙"]);

  const server = await startViewerServer({
    reader: host.reader,
    port: 0,
    pinned: () => readPinned(join(root, "characters")),
    setPinned: (name, pinned) => {
      const current = readPinned(join(root, "characters")).filter((item) => item !== name);
      if (pinned) current.push(name);
      return writePinned(join(root, "characters"), current);
    },
    deleteCharacter: (name) => {
      const target = join(root, "characters", name);
      if (!existsSync(target)) return { ok: false, error: "角色不存在" };
      for (const task of host.scheduler.list(name)) host.scheduler.cancel(task.id);
      rmSync(target, { recursive: true, force: true });
      return { ok: true };
    },
  });
  try {
    const listed = await (await fetch(`${server.url}/api/characters`)).json();
    const names = listed.characters.map((item) => item.name);
    assert.deepEqual(names.sort(), ["乙", "甲"]);
    assert.equal(listed.characters.find((item) => item.name === "乙").pinned, true);

    const pinned = await (
      await fetch(`${server.url}/api/characters/%E7%94%B2/pin`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pinned: true }),
      })
    ).json();
    assert.deepEqual(pinned.pinned.sort(), ["乙", "甲"]);

    host.scheduler.add({ characterName: "甲", label: "提醒", timestamps: ["2026-12-08 15:10:00"] });
    const deleted = await fetch(`${server.url}/api/characters/%E7%94%B2`, { method: "DELETE" });
    assert.equal(deleted.status, 200);
    assert.equal(existsSync(join(root, "characters", "甲")), false);
    assert.equal(host.scheduler.list("甲").length, 0);
    assert.equal(host.reader.list().some((item) => item.name === "甲"), false);
  } finally {
    await server.close();
  }
});

