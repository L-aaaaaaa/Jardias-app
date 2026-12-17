import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCharacterDirectory } from "../src/character/create.ts";
import { createArchiveStore } from "../src/character/archive-store.ts";
import { createCharacterReader } from "../src/server/characters.ts";
import {
  exportCharacterHistory,
  forkCharacterFromMessage,
  readCharacterTasks,
} from "../src/server/character-ops.ts";
import { startViewerServer } from "../src/server/server.ts";

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-character-ops-"));
  createCharacterDirectory({
    rootDirectory: root,
    name: "甲",
    systemPrompt: "你是甲。",
    identity: { system_prompt: "你是甲。" },
    runtime: { provider: "deepseek", ipu: "v4-flash" },
  });
  writeFileSync(join(root, "甲", "history.json"), JSON.stringify([
    { role: "user", content: "第一句", time: "2026-12-09 09:00:00" },
    { role: "assistant", content: "第一答", time: "2026-12-09 09:00:01" },
    { role: "user", content: "第二句", time: "2026-12-09 09:00:02" },
    { role: "assistant", content: "第二答", time: "2026-12-09 09:00:03" },
  ]), "utf8");
  writeFileSync(join(root, "甲", "tasks.json"), JSON.stringify([
    { id: "task-1", title: "写文档", status: "doing", createdAt: "2026-12-09 09:00:00", updatedAt: "2026-12-09 09:00:00" },
  ]), "utf8");
  return root;
}

test("导出：markdown 与 json 与历史一致", () => {
  const root = createFixture();
  const markdown = exportCharacterHistory(root, "甲", "markdown");
  assert.match(markdown.content, /第一句/);
  assert.match(markdown.content, /第二答/);
  assert.equal(markdown.filename, "甲-history.md");
  const json = exportCharacterHistory(root, "甲", "json");
  const parsed = JSON.parse(json.content) as Array<{ text: string }>;
  assert.deepEqual(parsed.map((message) => message.text), ["第一句", "第一答", "第二句", "第二答"]);
});

test("分叉：复制到指定消息，原角色不变", () => {
  const root = createFixture();
  const outcome = forkCharacterFromMessage(root, "甲", "甲-分支", 1);
  assert.equal(outcome.ok, true);
  const forked = JSON.parse(readFileSync(join(root, "甲-分支", "history.json"), "utf8")) as Array<{ content: string }>;
  assert.deepEqual(forked.map((message) => message.content), ["第一句", "第一答"]);
  const original = JSON.parse(readFileSync(join(root, "甲", "history.json"), "utf8")) as unknown[];
  assert.equal(original.length, 4);
  assert.equal(existsSync(join(root, "甲-分支", "config.json")), true);

  const duplicate = forkCharacterFromMessage(root, "甲", "甲", 1);
  assert.equal(duplicate.ok, false);
  const missing = forkCharacterFromMessage(root, "甲", "丙", 99);
  assert.equal(missing.ok, false);
  assert.match(missing.error ?? "", /没有 id=99/);
});

test("归档：默认列表隐藏，include=archived 可见；任务与反馈接口", async () => {
  const root = createFixture();
  const archived = createArchiveStore(join(root, "ui_state", "archived.json"));
  const feedback: Record<string, Record<string, "up" | "down">> = {};
  const reader = createCharacterReader(root);
  const server = await startViewerServer({
    reader,
    exportCharacter: (name, format) => exportCharacterHistory(root, name, format),
    archivedList: () => archived.list(),
    setArchived: (name, value) => archived.setArchived(name, value),
    forkCharacter: (name, newName, messageId) => forkCharacterFromMessage(root, name, newName, messageId),
    tasksOf: (name) => readCharacterTasks(root, name),
    feedbackOf: (name) => feedback[name] ?? {},
    setFeedback: (name, messageId, value) => {
      feedback[name] = feedback[name] ?? {};
      if (value === null) delete feedback[name][String(messageId)];
      else feedback[name][String(messageId)] = value;
      return feedback[name];
    },
    port: 0,
  });
  try {
    const exported = await fetch(`${server.url}/api/characters/${encodeURIComponent("甲")}/export?format=json`);
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get("content-disposition") ?? "", /attachment/);
    assert.match(exported.headers.get("content-disposition") ?? "", /\.json/);

    const forked = await fetch(`${server.url}/api/characters/${encodeURIComponent("甲")}/fork`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ newName: "甲-接口分支", messageId: 1 }),
    });
    assert.equal(forked.status, 200);

    await fetch(`${server.url}/api/characters/${encodeURIComponent("甲")}/archive`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ archived: true }),
    });
    const visible = await (await fetch(`${server.url}/api/characters`)).json();
    assert.equal(visible.characters.some((character: { name: string }) => character.name === "甲"), false);
    const all = await (await fetch(`${server.url}/api/characters?include=archived`)).json();
    assert.equal(all.characters.some((character: { name: string }) => character.name === "甲"), true);

    const tasks = await (await fetch(`${server.url}/api/characters/${encodeURIComponent("甲")}/tasks`)).json();
    assert.equal(tasks.tasks[0].title, "写文档");

    const liked = await (await fetch(`${server.url}/api/characters/${encodeURIComponent("甲")}/feedback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messageId: 1, value: "up" }),
    })).json();
    assert.equal(liked.feedback["1"], "up");
  } finally {
    await server.close();
  }
});
