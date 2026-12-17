import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPluginManager } from "../src/plugin-manager/plugin-manager.ts";

test("插件市场：安装/启停/卸载与启用脚本拼接", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-plugins-"));
  const source = join(root, "builtin", "demo");
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "jardias-plugin.json"), JSON.stringify({
    id: "demo",
    name: "演示插件",
    version: "1.0.0",
    entry: "index.js",
  }));
  writeFileSync(join(source, "index.js"), "window.Jardias.register({id:'demo',order:99,mount(){return {unmount(){}}}});");
  writeFileSync(join(root, "catalog.json"), JSON.stringify([{
    id: "demo",
    name: "演示插件",
    version: "1.0.0",
    source,
  }]));

  const manager = createPluginManager(root);
  const installed = manager.install("demo");
  assert.equal(installed.id, "demo");
  assert.equal(installed.enabled, true);
  assert.match(manager.enabledScripts(), /window\.Jardias\.register/);
  assert.equal(manager.enable("demo", false).enabled, false);
  assert.equal(manager.enabledScripts(), "");
  assert.equal(manager.enable("demo", true).enabled, true);
  assert.equal(manager.remove("demo"), true);
  assert.equal(manager.list().length, 0);
});
