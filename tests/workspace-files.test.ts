import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { createWorkspaceStore } from "../src/server/workspaces.ts";
import { startViewerServer } from "../src/server/server.ts";
import { createCharacterReader } from "../src/server/characters.ts";
import { resolveInsideRoot } from "../src/tool/workspace.ts";

test("多工作区：注册、最近使用、切换、删除；默认工作区删不掉", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-workspaces-"));
  const primary = join(root, "primary");
  const secondary = join(root, "secondary");
  mkdirSync(primary, { recursive: true });
  mkdirSync(secondary, { recursive: true });
  const store = createWorkspaceStore(join(root, "workspaces.json"), primary, "2026-12-08 09:00:00");
  assert.equal(store.current().path, primary);
  const added = store.add({ path: secondary, alias: "第二区" }, "2026-12-08 09:01:00");
  assert.equal(added.alias, "第二区");
  assert.equal(store.list().length, 2);
  assert.equal(store.setCurrent(added.id, "2026-12-08 09:02:00").path, secondary);
  assert.equal(store.current().id, added.id);
  assert.equal(store.remove("default"), false);
  assert.equal(store.remove(added.id), true);
  assert.equal(store.current().id, "default");
  assert.throws(() => store.add({ path: "relative/path" }, "2026-12-08 09:03:00"), /绝对路径/);
});

test("多工作区：切换后文件工具按新根目录解析，越界仍拒绝", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-workspaces-api-"));
  const primary = join(root, "primary");
  const secondary = join(root, "secondary");
  mkdirSync(primary, { recursive: true });
  mkdirSync(secondary, { recursive: true });
  writeFileSync(join(secondary, "hello.txt"), "hi", "utf8");
  const store = createWorkspaceStore(join(root, "workspaces.json"), primary, "2026-12-08 09:00:00");
  mkdirSync(join(root, "characters"), { recursive: true });
  const reader = createCharacterReader(join(root, "characters"));
  const server = await startViewerServer({
    reader,
    workspaces: store,
    workspacePath: () => store.current().path,
    listFiles: (path) => {
      const directory = resolveInsideRoot(store.current().path, path || ".");
      return readdirSync(directory, { withFileTypes: true }).map((entry) => ({
        name: entry.name,
        type: entry.isDirectory() ? "directory" as const : "file" as const,
        ...(entry.isFile() ? { size: statSync(join(directory, entry.name)).size } : {}),
      }));
    },
    readWorkspaceFile: (path) => ({ ok: true, text: readFileSync(resolveInsideRoot(store.current().path, path), "utf8") }),
    writeWorkspaceFile: (path, content) => {
      writeFileSync(resolveInsideRoot(store.current().path, path), content, "utf8");
      return { ok: true };
    },
    port: 0,
  });
  try {
    const added = await (await fetch(`${server.url}/api/workspaces`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: secondary, alias: "第二区" }),
    })).json();
    await fetch(`${server.url}/api/workspaces/current`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: added.workspace.id }),
    });
    const listed = await (await fetch(`${server.url}/api/files?path=.`)).json();
    assert.deepEqual(listed.entries.map((entry: { name: string }) => entry.name), ["hello.txt"]);

    const escaped = await fetch(`${server.url}/api/files?path=${encodeURIComponent("../primary")}`);
    assert.equal(escaped.status, 400);
  } finally {
    await server.close();
  }
});

test("文件页接口：上传 / 列表 / 下载 / 重命名 / 删除", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-files-api-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  const store = createWorkspaceStore(join(root, "workspaces.json"), workspace, createSteppingClock("2026-12-08 09:00:00").now());
  mkdirSync(join(root, "characters"), { recursive: true });
  const reader = createCharacterReader(join(root, "characters"));
  const server = await startViewerServer({
    reader,
    workspaces: store,
    workspacePath: () => workspace,
    listFiles: (path) => {
      const directory = resolveInsideRoot(workspace, path || ".");
      return readdirSync(directory, { withFileTypes: true }).map((entry) => ({
        name: entry.name,
        type: entry.isDirectory() ? "directory" as const : "file" as const,
      }));
    },
    port: 0,
  });
  try {
    const dataUrl = `data:text/plain;base64,${Buffer.from("上传内容").toString("base64")}`;
    const upload = await fetch(`${server.url}/api/files`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "docs/a.txt", dataUrl }),
    });
    assert.equal(upload.status, 200);
    assert.equal(readFileSync(join(workspace, "docs", "a.txt"), "utf8"), "上传内容");

    const download = await fetch(`${server.url}/api/files/download?path=${encodeURIComponent("docs/a.txt")}`);
    assert.equal(download.status, 200);
    assert.equal(await download.text(), "上传内容");
    assert.match(download.headers.get("content-disposition") ?? "", /attachment/);

    const renamed = await fetch(`${server.url}/api/files`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from: "docs/a.txt", to: "docs/b.txt" }),
    });
    assert.equal(renamed.status, 200);
    assert.equal(existsSync(join(workspace, "docs", "a.txt")), false);
    assert.equal(readFileSync(join(workspace, "docs", "b.txt"), "utf8"), "上传内容");

    const removed = await fetch(`${server.url}/api/files?path=${encodeURIComponent("docs/b.txt")}`, { method: "DELETE" });
    assert.equal(removed.status, 200);
    assert.equal(existsSync(join(workspace, "docs", "b.txt")), false);
  } finally {
    await server.close();
  }
});
