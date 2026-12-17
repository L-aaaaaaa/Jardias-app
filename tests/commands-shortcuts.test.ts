import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { BUILTIN_COMMANDS, findCommand, parseCommand } from "../src/server/commands.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createPreferencesStore } from "../src/server/preferences.ts";
import { startViewerServer } from "../src/server/server.ts";
import { DEFAULT_SHORTCUTS, normalizeShortcut, resolveShortcuts } from "../src/server/shortcuts.ts";

test("斜杠命令：解析命令名与参数，非命令不算命令", () => {
  assert.deepEqual(parseCommand("/help"), { name: "help", args: [], raw: "/help" });
  assert.deepEqual(parseCommand("  /MODEL minimax/M4 max  "), {
    name: "model",
    args: ["minimax/M4", "max"],
    raw: "/MODEL minimax/M4 max",
  });
  assert.equal(parseCommand("/"), undefined);
  assert.equal(parseCommand("  /   "), undefined);
  assert.equal(parseCommand("hello"), undefined);
  assert.equal(parseCommand("//"), undefined, "空名字不算命令");
  assert.equal(findCommand("export")?.scope, "server");
  assert.equal(findCommand("nope"), undefined);
});

test("快捷键：修饰键别名与顺序归一化", () => {
  assert.equal(normalizeShortcut("ctrl+enter"), "Ctrl+Enter");
  assert.equal(normalizeShortcut("shift+ctrl+k"), "Ctrl+Shift+K");
  assert.equal(normalizeShortcut("option+esc"), "Alt+Escape");
  assert.equal(normalizeShortcut("MOD+/"), "Mod+/");
  assert.equal(normalizeShortcut("hyper+k"), undefined);
  assert.equal(normalizeShortcut("+"), undefined);
});

test("快捷键：默认值、覆盖、非法项与冲突", () => {
  const defaults = resolveShortcuts();
  assert.deepEqual(defaults.shortcuts, DEFAULT_SHORTCUTS);
  assert.deepEqual(defaults.invalid, []);
  assert.deepEqual(defaults.conflicts, []);

  const overridden = resolveShortcuts({ send: "ctrl+enter" });
  assert.equal(overridden.shortcuts.send, "Ctrl+Enter");
  assert.equal(overridden.shortcuts.close, "Escape", "未覆盖的保持默认");

  const bad = resolveShortcuts({ send: "hyper+enter" });
  assert.equal(bad.shortcuts.send, DEFAULT_SHORTCUTS.send);
  assert.deepEqual(bad.invalid, [{ action: "send", value: "hyper+enter" }]);

  const conflict = resolveShortcuts({ send: "ctrl+enter", close: "ctrl+enter" });
  assert.deepEqual(conflict.conflicts, [{ combo: "Ctrl+Enter", actions: ["close", "send"] }]);
});

test("命令与快捷键接口：目录、默认表、偏好合并与冲突", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-commands-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 12:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  const store = createPreferencesStore(join(root, "preferences.json"));
  const server = await startViewerServer({ reader: host.reader, port: 0, preferences: store });
  try {
    const commands = await (await fetch(`${server.url}/api/commands`)).json();
    assert.deepEqual(
      commands.commands.map((command: { name: string }) => command.name),
      BUILTIN_COMMANDS.map((command) => command.name),
    );

    const defaults = await (await fetch(`${server.url}/api/shortcuts`)).json();
    assert.deepEqual(defaults.shortcuts, DEFAULT_SHORTCUTS);

    store.update({ shortcuts: { send: "Ctrl+Enter", close: "ctrl+enter" } });
    const merged = await (await fetch(`${server.url}/api/shortcuts`)).json();
    assert.equal(merged.shortcuts.send, "Ctrl+Enter");
    assert.deepEqual(merged.conflicts, [{ combo: "Ctrl+Enter", actions: ["close", "send"] }]);
  } finally {
    await server.close();
  }
});
