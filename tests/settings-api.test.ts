import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { startViewerServer } from "../src/server/server.ts";
import { resolveInsideRoot } from "../src/tool/workspace.ts";

test("设置接口：目录、身份读写、运行时读写", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-settings-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 12:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "设置角色", title: "原头衔", systemPrompt: "你是设置角色。" });
  const identity = { system_prompt: "你是设置角色。", title: "原头衔" };
  const server = await startViewerServer({
    reader: host.reader,
    port: 0,
    catalog: [{ provider: "deepseek", ipus: [{ name: "v4-flash", model: "deepseek-v4-flash", caps: ["text"] }] }],
    identityOf: () => identity,
    updateIdentity: (_name, patch) => {
      if (typeof patch.title === "string") identity.title = patch.title;
      if (typeof patch.system_prompt === "string") identity.system_prompt = patch.system_prompt;
      return identity;
    },
    runtimeOf: () => ({ provider: "deepseek", ipu: "v4-flash", temperature: 1 }),
    setRuntime: (_name, patch) => ({ provider: "deepseek", ipu: "v4-flash", temperature: Number(patch.temperature ?? 1) }),
  });
  try {
    const catalog = await (await fetch(`${server.url}/api/ipu-catalog`)).json();
    assert.equal(catalog.catalog[0].ipus[0].name, "v4-flash");

    const gotIdentity = await (await fetch(`${server.url}/api/characters/%E8%AE%BE%E7%BD%AE%E8%A7%92%E8%89%B2/identity`)).json();
    assert.equal(gotIdentity.identity.title, "原头衔");

    const updated = await (
      await fetch(`${server.url}/api/characters/%E8%AE%BE%E7%BD%AE%E8%A7%92%E8%89%B2/identity`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "新头衔" }),
      })
    ).json();
    assert.equal(updated.identity.title, "新头衔");

    const runtime = await (await fetch(`${server.url}/api/characters/%E8%AE%BE%E7%BD%AE%E8%A7%92%E8%89%B2/runtime`)).json();
    assert.equal(runtime.runtime.temperature, 1);

    const savedResponse = await fetch(`${server.url}/api/characters/%E8%AE%BE%E7%BD%AE%E8%A7%92%E8%89%B2/runtime`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ temperature: 0.3 }),
    });
    const savedRuntime = await savedResponse.json();
    assert.equal(savedResponse.status, 200, JSON.stringify(savedRuntime));
    assert.equal(savedRuntime.runtime.temperature, 0.3);
  } finally {
    await server.close();
  }
});



test("时策接口：列表与取消", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-schedule-api-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 12:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "任务角色", systemPrompt: "你是任务角色。" });
  const task = host.scheduler.add({
    characterName: "任务角色",
    label: "提醒喝水",
    timestamps: ["2026-12-08 12:10:00"],
  });
  const server = await startViewerServer({
    reader: host.reader,
    port: 0,
    scheduleList: () => host.scheduler.list(),
    cancelSchedule: (id) => host.scheduler.cancel(id),
  });
  try {
    const listed = await (await fetch(`${server.url}/api/schedule`)).json();
    assert.equal(listed.tasks[0].label, "提醒喝水");
    const cancelled = await fetch(`${server.url}/api/schedule/${task.id}/cancel`, { method: "POST" });
    assert.equal(cancelled.status, 200);
    const after = await (await fetch(`${server.url}/api/schedule`)).json();
    assert.equal(after.tasks.length, 0);
  } finally {
    await server.close();
  }
});

test("文件与搜索接口：列目录、读写、搜索消息", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-files-api-"));
  const workspace = join(root, "workspace");
  mkdirSync(join(workspace, "src"), { recursive: true });
  writeFileSync(join(workspace, "src", "note.txt"), "hello", "utf8");
  mkdirSync(join(root, "characters"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 12:00:00"),
    workspaceDirectory: workspace,
  });
  host.createCharacter({ name: "文件角色", systemPrompt: "你是文件角色。" });
  await host.chat.send({ name: "文件角色", text: "暗号是青鸟" });
  const server = await startViewerServer({
    reader: host.reader,
    port: 0,
    listFiles: (path) => readdirSync(resolveInsideRoot(workspace, path || "."), { withFileTypes: true }).map((entry) => ({
      name: entry.name,
      type: entry.isDirectory() ? ("directory" as const) : ("file" as const),
    })),
    readWorkspaceFile: (path) => ({ ok: true, text: readFileSync(resolveInsideRoot(workspace, path), "utf8") }),
    writeWorkspaceFile: (path, content) => {
      writeFileSync(resolveInsideRoot(workspace, path), content, "utf8");
      return { ok: true };
    },
    search: (query) => host.reader
      .history("文件角色")
      .filter((message) => message.text.includes(query))
      .map((message) => ({ character: "文件角色", role: message.role, id: message.id, text: message.text })),
  });
  try {
    const listed = await (await fetch(`${server.url}/api/files?path=src`)).json();
    assert.equal(listed.entries[0].name, "note.txt");

    const content = await (await fetch(`${server.url}/api/files/content?path=src/note.txt`)).json();
    assert.equal(content.text, "hello");

    const saved = await fetch(`${server.url}/api/files/content?path=src/note.txt`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "changed" }),
    });
    assert.equal(saved.status, 200);
    assert.equal(readFileSync(join(workspace, "src", "note.txt"), "utf8"), "changed");

    const searched = await (await fetch(`${server.url}/api/search?q=${encodeURIComponent("青鸟")}`)).json();
    assert.ok(searched.results.length >= 1);
    assert.equal(searched.results[0].character, "文件角色");
  } finally {
    await server.close();
  }
});

test("批量审批：一次批准多条待办", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-bulk-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 12:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "批量角色", systemPrompt: "你是批量角色。" });
  await host.tools.invoke("批量角色", "write_file", { path: "a.txt", content: "a" });
  await host.tools.invoke("批量角色", "write_file", { path: "b.txt", content: "b" });
  const ids = host.approvals.list("pending").map((approval) => approval.id);
  assert.equal(ids.length, 2);

  const server = await startViewerServer({
    reader: host.reader,
    port: 0,
    decideApprovals: async (list, action, approver) => {
      const results = [];
      for (const id of list) {
        if (action === "approve") await host.approve(id, approver);
        else host.approvals.reject(id, approver);
        results.push({ id, status: "done" });
      }
      return results;
    },
  });
  try {
    const response = await fetch(`${server.url}/api/approvals/bulk`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids, action: "approve", approver: "test" }),
    });
    const payload = await response.json();
    assert.equal(payload.results.length, 2);
    assert.equal(host.approvals.list("pending").length, 0);
  } finally {
    await server.close();
  }
});
