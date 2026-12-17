import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createPreferencesStore, DEFAULT_PREFERENCES } from "../src/server/preferences.ts";
import { startViewerServer } from "../src/server/server.ts";

test("全局偏好：没有文件时返回默认值", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-prefs-"));
  const store = createPreferencesStore(join(root, "preferences.json"), {
    characterDirectory: join(root, "character-preferences"),
  });
  assert.deepEqual(store.read(), DEFAULT_PREFERENCES);
});

test("全局偏好：更新后落盘并合并默认值", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-prefs-"));
  const file = join(root, "preferences.json");
  const store = createPreferencesStore(file);
  const outcome = store.update({ theme: "dark", fontSize: 18, reasoningEffort: "xhigh" });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.preferences.theme, "dark");
  assert.equal(outcome.preferences.fontSize, 18);
  assert.equal(outcome.preferences.language, "zh", "未传的项保持默认");
  assert.deepEqual(store.read(), outcome.preferences);
  const onDisk = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  assert.equal(onDisk.theme, "dark");
  assert.equal(onDisk.fontSize, 18);
});

test("全局偏好：未知项、越界值、坏快捷键都会被拒绝且不落盘", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-prefs-"));
  const file = join(root, "preferences.json");
  const store = createPreferencesStore(file);

  for (const bad of [
    { unknown: 1 },
    { theme: "neon" },
    { fontSize: 40 },
    { fontSize: 13.5 },
    { reasoningEffort: "none" },
    { permissionPreset: "root" },
    { imageDetail: "ultra" },
    { imageMaxLongSidePixel: 100 },
    { imageMaxLongSidePixel: 8193 },
    { imageMaxLongSidePixel: 1024.5 },
    { videoDetail: "ultra" },
    { videoFps: 0 },
    { videoFps: 6 },
    { cuaMode: "neon" },
    { shortcuts: { send: 123 } },
    { shortcuts: Object.fromEntries(Array.from({ length: 21 }, (_, index) => [`k${index}`, "Ctrl+K"])) },
    { allowedPaths: ["relative/path"] },
    { allowedPaths: Array.from({ length: 21 }, (_, index) => `C:\\whitelist-${index}`) },
    { allowedPaths: [123] },
  ]) {
    const outcome = store.update(bad);
    assert.equal(outcome.ok, false, JSON.stringify(bad));
    assert.match((outcome as { error: string }).error, /./);
  }
  assert.deepEqual(store.read(), DEFAULT_PREFERENCES);
});

test("路径白名单：绝对路径归一化、去重，空行被忽略", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-prefs-paths-"));
  const store = createPreferencesStore(join(root, "preferences.json"));
  const directory = join(root, "repo");
  const outcome = store.update({ allowedPaths: [`${directory}${sep}.`, "", `  ${directory}  `] });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.deepEqual(outcome.preferences.allowedPaths, [directory]);
  assert.deepEqual(store.read().allowedPaths, [directory]);
});

test("全局偏好：电脑操作模式默认前台，切到后台后读回", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-prefs-cua-"));
  const store = createPreferencesStore(join(root, "preferences.json"));
  assert.equal(store.read().cuaMode, "foreground");
  const outcome = store.update({ cuaMode: "background" });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.preferences.cuaMode, "background");
  assert.equal(store.read().cuaMode, "background");
});

test("全局偏好：图片长边上限与视频清晰度/帧率可写入并读回", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-prefs-media-"));
  const store = createPreferencesStore(join(root, "preferences.json"));
  const outcome = store.update({ imageMaxLongSidePixel: 1024, videoDetail: "low", videoFps: 1.5 });
  assert.equal(outcome.ok, true);
  const stored = store.read();
  assert.equal(stored.imageMaxLongSidePixel, 1024);
  assert.equal(stored.videoDetail, "low");
  assert.equal(stored.videoFps, 1.5);
});

test("全局偏好：文件损坏时退回默认值，不让服务起不来", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-prefs-"));
  const file = join(root, "preferences.json");
  writeFileSync(file, "{ not json", "utf8");
  const store = createPreferencesStore(file);
  assert.deepEqual(store.read(), DEFAULT_PREFERENCES);
});

test("偏好分层：默认 < 全局 < 角色，角色覆盖不污染全局", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-prefs-layers-"));
  const store = createPreferencesStore(join(root, "preferences.json"), {
    characterDirectory: join(root, "character-preferences"),
  });
  assert.equal(store.update({ theme: "dark", fontSize: 16 }).ok, true);
  assert.equal(store.update({ theme: "light", fontSize: 18, reasoningEffort: "low" }, "角色A").ok, true);

  const global = store.read();
  assert.equal(global.theme, "dark");
  assert.equal(global.fontSize, 16);

  const character = store.read("角色A");
  assert.equal(character.theme, "light");
  assert.equal(character.fontSize, 18);
  assert.equal(character.reasoningEffort, "low");
  assert.equal(character.language, "zh", "未覆盖的项回到全局/默认");

  const layers = store.layers("角色A");
  assert.equal(layers.global.theme, "dark");
  assert.equal(layers.character?.theme, "light");
  assert.equal(layers.effective.theme, "light");

  const other = store.read("角色B");
  assert.equal(other.theme, "dark", "其他角色仍用全局");
});

test("偏好分层：非法角色名与未启用角色目录都明确拒绝", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-prefs-bad-"));
  const withCharacters = createPreferencesStore(join(root, "preferences.json"), {
    characterDirectory: join(root, "character-preferences"),
  });
  for (const name of ["../escape", "a/b", ".", "..", ""]) {
    const outcome = withCharacters.update({ theme: "dark" }, name);
    assert.equal(outcome.ok, false, name);
  }
  const globalOnly = createPreferencesStore(join(root, "global.json"));
  const rejected = globalOnly.update({ theme: "dark" }, "角色A");
  assert.equal(rejected.ok, false);
  assert.match((rejected as { error: string }).error, /角色级偏好未启用/);
});

test("偏好分层：清掉角色覆盖键后回到全局，其余覆盖保留", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-prefs-clear-"));
  const store = createPreferencesStore(join(root, "preferences.json"), {
    characterDirectory: join(root, "character-preferences"),
  });
  store.update({ theme: "dark", language: "en" });
  store.update({ theme: "light", fontSize: 18 }, "角色A");
  assert.equal(store.read("角色A").theme, "light");

  const cleared = store.clear(["theme"], "角色A");
  assert.equal(cleared.ok, true);
  assert.equal(store.read("角色A").theme, "dark", "回到全局");
  assert.equal(store.read("角色A").fontSize, 18, "其他覆盖保留");

  const unknown = store.clear(["nope"], "角色A");
  assert.equal(unknown.ok, false);
  const empty = store.clear([], "角色A");
  assert.equal(empty.ok, false);
});

test("偏好接口：GET 默认、PUT 保存、非法值 400", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-prefs-api-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 12:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  const store = createPreferencesStore(join(root, "preferences.json"), {
    characterDirectory: join(root, "character-preferences"),
  });
  const server = await startViewerServer({ reader: host.reader, port: 0, preferences: store });
  try {
    const initial = await (await fetch(`${server.url}/api/preferences`)).json();
    assert.equal(initial.preferences.theme, "system");

    const put = await fetch(`${server.url}/api/preferences`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ theme: "dark", language: "en", shortcuts: { send: "Ctrl+Enter" } }),
    });
    assert.equal(put.status, 200);
    const saved = await put.json();
    assert.equal(saved.preferences.theme, "dark");
    assert.equal(saved.preferences.language, "en");
    assert.deepEqual(saved.preferences.shortcuts, { send: "Ctrl+Enter" });

    const reread = await (await fetch(`${server.url}/api/preferences`)).json();
    assert.equal(reread.preferences.theme, "dark");

    const bad = await fetch(`${server.url}/api/preferences`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ theme: "neon" }),
    });
    assert.equal(bad.status, 400);

    const characterPath = `${server.url}/api/preferences?character=${encodeURIComponent("角色A")}`;
    const putCharacter = await fetch(characterPath, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ theme: "light" }),
    });
    assert.equal(putCharacter.status, 200);
    const character = await (await fetch(characterPath)).json();
    assert.equal(character.preferences.theme, "light");
    assert.equal(character.layers.global.theme, "dark");
    const globalAgain = await (await fetch(`${server.url}/api/preferences`)).json();
    assert.equal(globalAgain.preferences.theme, "dark", "角色覆盖不影响全局");

    const removed = await fetch(`${characterPath}&key=theme`, { method: "DELETE" });
    assert.equal(removed.status, 200);
    const characterAfter = await (await fetch(characterPath)).json();
    assert.equal(characterAfter.preferences.theme, "dark", "删除覆盖后回到全局");
  } finally {
    await server.close();
  }
});
