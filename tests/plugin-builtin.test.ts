import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createPluginManager } from "../src/plugin-manager/plugin-manager.ts";
import { BUILTIN_UI_PLUGINS, CORE_PLUGINS, uiPluginNote } from "../src/server/ui-plugins.ts";

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-builtin-"));
  const source = join(root, "builtin", "hello");
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "jardias-plugin.json"), JSON.stringify({ id: "hello", name: "Hello", version: "1.0.0", entry: "index.js" }), "utf8");
  writeFileSync(join(source, "index.js"), "window.Jardias.register({ id: 'hello', order: 90, mount() { return { unmount() {} }; } });", "utf8");
  writeFileSync(join(root, "catalog.json"), JSON.stringify([
    { id: "hello", name: "Hello", version: "1.0.0", source },
  ]), "utf8");
  return { root };
}

test("内置插件：首次启动自动安装并启用，之后尊重用户停用/卸载", () => {
  const { root } = createFixture();
  const manager = createPluginManager(root);
  const seeded = manager.seedBuiltins();
  assert.equal(seeded.length, 1);
  assert.equal(seeded[0].id, "hello");
  const installed = manager.list();
  assert.equal(installed.length, 1);
  assert.equal(installed[0].enabled, true);
  assert.match(manager.enabledScripts(), /plugin: hello/);
  assert.match(manager.scriptOf("hello") ?? "", /Jardias\.register/);

  // 用户停用后，重启不会再被自动启用。
  manager.enable("hello", false);
  const restarted = createPluginManager(root);
  assert.equal(restarted.seedBuiltins().length, 0);
  assert.equal(restarted.list()[0].enabled, false);

  // 用户卸载后，重启不会重新装回。
  restarted.remove("hello");
  const again = createPluginManager(root);
  assert.equal(again.seedBuiltins().length, 0);
  assert.equal(again.list().length, 0);
  assert.equal(again.scriptOf("hello"), null);
});

test("内置插件：非 builtin 来源不会被自动安装", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-builtin-external-"));
  const source = join(root, "external", "other");
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "jardias-plugin.json"), JSON.stringify({ id: "other", name: "Other", version: "1.0.0" }), "utf8");
  writeFileSync(join(source, "index.js"), "window.Jardias.register({ id: 'other', order: 90, mount() { return { unmount() {} }; } });", "utf8");
  writeFileSync(join(root, "catalog.json"), JSON.stringify([{ id: "other", name: "Other", version: "1.0.0", source }]), "utf8");
  const manager = createPluginManager(root);
  assert.equal(manager.seedBuiltins().length, 0);
  assert.equal(manager.list().length, 0);
});

test("插件清单：可拔插界面插件 id 唯一，设置归核心、覆盖主要界面", () => {
  const ids = BUILTIN_UI_PLUGINS.map((plugin) => plugin.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes("chat"));
  assert.ok(ids.includes("characters"));
  assert.equal(ids.includes("settings"), false, "设置应归到核心插件，不出现在可拔插列表");
  assert.equal(CORE_PLUGINS.find((plugin) => plugin.id === "settings")?.core, true);
  assert.ok(BUILTIN_UI_PLUGINS.length >= 10);
});

test("插件可移植性备注：核心面板标「涉及核心」，能改造的标「部分兼容」", () => {
  const ids = BUILTIN_UI_PLUGINS.map((plugin) => plugin.id);
  assert.ok(ids.includes("character-config"), "角色档案也要在可拔插清单里");

  const notes = new Map(BUILTIN_UI_PLUGINS.map((plugin) => [plugin.id, uiPluginNote(plugin)]));
  assert.equal(notes.get("chat"), "涉及核心");
  assert.equal(notes.get("character-config"), "涉及核心");
  assert.equal(notes.get("files"), "部分兼容");
  assert.equal(notes.get("search"), "部分兼容 · 涉及核心");

  // 核心插件一律不可移植；它们只能随整份代码库一起替换。
  const coreNotes = new Set(CORE_PLUGINS.map((plugin) => uiPluginNote(plugin)));
  assert.deepEqual([...coreNotes], ["涉及核心"]);

  const portability = new Set(BUILTIN_UI_PLUGINS.map((plugin) => plugin.portability));
  for (const value of portability) {
    assert.ok(["direct", "partial", "incompatible"].includes(value), `未知的 portability：${value}`);
  }
});
