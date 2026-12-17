import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCuaTools, type CuaToolsOptions } from "../src/integrations/cua-tools.ts";
import { accessOfTool } from "../src/tool/access.ts";
import type { ToolDefinition, ToolResult } from "../src/tool/registry.ts";

/**
 * 假边车：不碰真实桌面，只按 JSON 行协议回固定结果，并把收到的请求写到日志。
 * mode: echo / error / garbage / hang / exit-once。
 */
const FAKE_BRIDGE = `
const fs = require("node:fs");
const readline = require("node:readline");
const [mode, logPath, markerPath] = process.argv.slice(2);
if (mode === "exit-once" && markerPath && !fs.existsSync(markerPath)) {
  fs.writeFileSync(markerPath, "1");
  process.exit(7);
}
let idle = null;
function scheduleExit() {
  if (mode === "persistent") return;
  clearTimeout(idle);
  idle = setTimeout(() => process.exit(0), mode === "hang" ? 400 : 150);
}
const lines = readline.createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (!line.trim()) return;
  const request = JSON.parse(line);
  fs.appendFileSync(logPath, JSON.stringify(request) + "\\n");
  if (mode === "hang") {
    scheduleExit();
    return;
  }
  const params = request.params || {};
  let response;
  if (mode === "error") {
    response = { ok: false, error: "窗口已最小化，无法截图" };
  } else if (mode === "garbage") {
    process.stdout.write("not-json\\n");
    scheduleExit();
    return;
  } else if (request.command === "screenshot") {
    response = { ok: true, path: params.path, width: 640, height: 480 };
    if (params.window) response.window = { handle: 1001, title: params.window };
  } else if (request.command === "windows") {
    response = { ok: true, windows: [{ handle: 1001, title: "记事本", class: "Notepad", bounds: { x: 10, y: 20, width: 800, height: 600 } }] };
  } else if (request.command === "ax") {
    response = {
      ok: true,
      snapshot: 3,
      handle: 1001,
      title: "记事本",
      count: 2,
      truncated: false,
      maxElements: params.maxElements || 800,
      maxDepth: params.maxDepth || 15,
      elements: [
        { id: "42/7", name: "确定", controlType: "ButtonControl", automationId: "okButton", bounds: { x: 20, y: 30, width: 80, height: 24 }, isEnabled: true, focusable: true },
        { id: "42/8", name: "", controlType: "EditControl", automationId: "", bounds: { x: 100, y: 30, width: 200, height: 24 }, isEnabled: false, focusable: false },
      ],
    };
  } else if (request.command === "click_element") {
    response = { ok: true, dispatched: true, used: params.id === "42/8" ? "pointer" : "uia", pattern: "Invoke" };
  } else if (request.command === "type_element") {
    response = { ok: true, dispatched: true, used: params.text === "指针" ? "pointer" : "uia", pattern: "Value" };
  } else {
    response = { ok: true, echo: request };
  }
  process.stdout.write(JSON.stringify(response) + "\\n");
  scheduleExit();
});
`;

interface Fixture {
  root: string;
  logPath: string;
  screenshotDirectory: string;
  tools: ToolDefinition[];
}

function setup(mode: string, overrides: Partial<CuaToolsOptions> = {}): Fixture {
  const root = mkdtempSync(join(tmpdir(), "jardias3-cua-"));
  const script = join(root, "fake-bridge.cjs");
  writeFileSync(script, FAKE_BRIDGE, "utf8");
  const logPath = join(root, "requests.log");
  const markerPath = join(root, "marker");
  const screenshotDirectory = join(root, "screenshots");
  const tools = createCuaTools({
    screenshotDirectory,
    python: process.execPath,
    script,
    args: [mode, logPath, markerPath],
    timeoutMs: 2000,
    ...overrides,
  });
  return { root, logPath, screenshotDirectory, tools };
}

function requests(logPath: string): any[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

async function invokeTool(
  tools: ToolDefinition[],
  name: string,
  args: Record<string, unknown>,
  context: Record<string, unknown> = {},
): Promise<ToolResult> {
  const tool = tools.find((item) => item.name === name);
  assert.ok(tool, `缺少工具 ${name}`);
  return tool.invoke(context as any, args);
}

test("CUA 工具：新增工具可用、旧工具保留，权限分类正确", () => {
  const fixture = setup("echo");
  const names = fixture.tools.map((tool) => tool.name);
  for (const name of [
    "computer_screenshot", "computer_windows", "computer_activate",
    "computer_click", "computer_type", "computer_key",
    "computer_ax", "computer_click_element", "computer_type_element",
  ]) {
    assert.ok(names.includes(name), `缺少工具 ${name}`);
  }
  assert.equal(accessOfTool("computer_ax"), "read");
  assert.equal(accessOfTool("computer_screenshot"), "read");
  assert.equal(accessOfTool("computer_click_element"), "execute");
  assert.equal(accessOfTool("computer_type_element"), "execute");
});

test("CUA 模式：后台拒绝前台工具，元素工具带 mode；前台放行", async () => {
  let mode: "foreground" | "background" = "background";
  const fixture = setup("echo", { modeFor: () => mode });
  const context = { characterName: "测试员" };

  const refusedClick = await invokeTool(fixture.tools, "computer_click", { x: 10, y: 20 }, context);
  assert.equal(refusedClick.ok, false);
  assert.match(refusedClick.text, /后台模式/);
  const refusedKey = await invokeTool(fixture.tools, "computer_key", { keys: "enter" }, context);
  assert.equal(refusedKey.ok, false);
  const refusedActivate = await invokeTool(fixture.tools, "computer_activate", { title: "记事本" }, context);
  assert.equal(refusedActivate.ok, false);
  assert.equal(requests(fixture.logPath).length, 0);

  const elementClick = await invokeTool(fixture.tools, "computer_click_element", { id: "42/7" }, context);
  assert.equal(elementClick.ok, true);
  const elementType = await invokeTool(fixture.tools, "computer_type_element", { id: "42/8", text: "abc" }, context);
  assert.equal(elementType.ok, true);
  const elementRequests = requests(fixture.logPath);
  assert.equal(elementRequests.length, 2);
  assert.equal(elementRequests[0].params.mode, "background");
  assert.equal(elementRequests[1].params.mode, "background");

  mode = "foreground";
  const click = await invokeTool(fixture.tools, "computer_click", { x: 10, y: 20 }, context);
  assert.equal(click.ok, true);
  const clickRequest = requests(fixture.logPath).at(-1);
  assert.equal(clickRequest.command, "click");
  assert.equal(clickRequest.params.mode, "foreground");
});

test("computer_screenshot：可只截指定窗口并映射参数，默认仍是整桌面", async () => {
  const fixture = setup("echo");
  const result = await invokeTool(fixture.tools, "computer_screenshot", { name: "window-shot", window: "记事本" });
  assert.equal(result.ok, true);
  assert.match(result.text, /截图已保存/);
  assert.match(result.text, /640x480/);
  assert.match(result.text, /窗口：记事本/);
  const first = requests(fixture.logPath)[0];
  assert.equal(first.command, "screenshot");
  assert.equal(first.params.window, "记事本");
  assert.equal(first.params.path, join(fixture.screenshotDirectory, "window-shot.png"));
  assert.equal("handle" in first.params, false);

  const desktop = await invokeTool(fixture.tools, "computer_screenshot", { name: "desktop-shot.png" });
  assert.equal(desktop.ok, true);
  const second = requests(fixture.logPath)[1];
  assert.equal(second.params.path, join(fixture.screenshotDirectory, "desktop-shot.png"));
  assert.equal("window" in second.params, false);
  assert.equal("handle" in second.params, false);
});

test("computer_ax：参数映射与元素行格式", async () => {
  const fixture = setup("echo");
  const result = await invokeTool(fixture.tools, "computer_ax", { window: "记事本", max_elements: 50, max_depth: 5 });
  assert.equal(result.ok, true);
  assert.match(result.text, /窗口：记事本（handle 1001），快照 #3，共 2 个元素/);
  assert.match(result.text, /42\/7 \| ButtonControl \| 确定 #okButton \| 20,30,80x24 \| focusable/);
  assert.match(result.text, /42\/8 \| EditControl \| \(无名\) \| 100,30,200x24 \| disabled/);
  assert.deepEqual(requests(fixture.logPath)[0], {
    command: "ax",
    params: { window: "记事本", maxElements: 50, maxDepth: 5 },
  });
});

test("computer_click_element / computer_type_element：参数映射与执行方式说明", async () => {
  const fixture = setup("echo");
  const clicked = await invokeTool(fixture.tools, "computer_click_element", { id: "42/7", button: "left", clicks: 2 });
  assert.equal(clicked.ok, true);
  assert.match(clicked.text, /UI Automation 后台点击元素（Invoke）/);
  const pointer = await invokeTool(fixture.tools, "computer_click_element", { id: "42/8" });
  assert.equal(pointer.ok, true);
  assert.match(pointer.text, /指针点击元素中心/);
  const typed = await invokeTool(fixture.tools, "computer_type_element", { id: "42/8", text: "hello" });
  assert.equal(typed.ok, true);
  assert.match(typed.text, /UI Automation 设置文本（Value）/);
  const typedPointer = await invokeTool(fixture.tools, "computer_type_element", { id: "42/8", text: "指针" });
  assert.equal(typedPointer.ok, true);
  assert.match(typedPointer.text, /聚焦元素并用键盘输入文本/);

  const sent = requests(fixture.logPath);
  assert.deepEqual(sent[0].params, { id: "42/7", button: "left", clicks: 2, mode: "foreground" });
  assert.deepEqual(sent[1].params, { id: "42/8", mode: "foreground" });
  assert.deepEqual(sent[2].params, { id: "42/8", text: "hello", mode: "foreground" });
  assert.deepEqual(sent[3].params, { id: "42/8", text: "指针", mode: "foreground" });
});

test("computer_click：window 映射为 expect_window，旧参数保持兼容", async () => {
  const fixture = setup("echo");
  const guarded = await invokeTool(fixture.tools, "computer_click", { x: 10, y: 20, window: "记事本" });
  assert.equal(guarded.ok, true);
  const legacy = await invokeTool(fixture.tools, "computer_click", { x: 30, y: 40, clicks: 2, button: "right" });
  assert.equal(legacy.ok, true);
  const sent = requests(fixture.logPath);
  assert.deepEqual(sent[0].params, { x: 10, y: 20, expect_window: "记事本", mode: "foreground" });
  assert.deepEqual(sent[1].params, { x: 30, y: 40, button: "right", clicks: 2, mode: "foreground" });
});

test("CUA 参数校验：非法输入不发请求", async () => {
  const fixture = setup("echo");
  const missing = await invokeTool(fixture.tools, "computer_ax", {});
  assert.equal(missing.ok, false);
  assert.match(missing.text, /window 或 handle/);
  const emptyId = await invokeTool(fixture.tools, "computer_click_element", { id: "  " });
  assert.equal(emptyId.ok, false);
  const badDepth = await invokeTool(fixture.tools, "computer_ax", { window: "记事本", max_depth: 0 });
  assert.equal(badDepth.ok, false);
  const badHandle = await invokeTool(fixture.tools, "computer_screenshot", { handle: -1 });
  assert.equal(badHandle.ok, false);
  const badType = await invokeTool(fixture.tools, "computer_type_element", { id: "42/7", text: 123 });
  assert.equal(badType.ok, false);
  const badClick = await invokeTool(fixture.tools, "computer_click", { x: Number.NaN, y: 1 });
  assert.equal(badClick.ok, false);
  const badButton = await invokeTool(fixture.tools, "computer_click_element", { id: "42/7", button: "back" });
  assert.equal(badButton.ok, false);
  assert.deepEqual(requests(fixture.logPath), []);
});

test("CUA 边车错误：以 ok:false 和可读文本返回", async () => {
  const fixture = setup("error");
  const result = await invokeTool(fixture.tools, "computer_screenshot", { name: "x.png" });
  assert.deepEqual(result, { ok: false, text: "窗口已最小化，无法截图" });
  const ax = await invokeTool(fixture.tools, "computer_ax", { window: "记事本" });
  assert.deepEqual(ax, { ok: false, text: "窗口已最小化，无法截图" });
});

test("CUA 边车返回非法 JSON：该请求失败并给出可读错误", async () => {
  const fixture = setup("garbage");
  const result = await invokeTool(fixture.tools, "computer_windows", {});
  assert.equal(result.ok, false);
  assert.ok(result.text.length > 0);
});

test("CUA 超时：pending 请求被移除并返回可读错误", async () => {
  const fixture = setup("hang", { timeoutMs: 60 });
  const result = await invokeTool(fixture.tools, "computer_windows", {});
  assert.equal(result.ok, false);
  assert.match(result.text, /CUA 调用超时（60ms）/);
});

test("CUA 边车退出：所有 pending 请求失败，下一次调用自动重启", async () => {
  const fixture = setup("exit-once");
  const results = await Promise.all([
    invokeTool(fixture.tools, "computer_windows", {}),
    invokeTool(fixture.tools, "computer_windows", {}),
  ]);
  for (const result of results) {
    assert.equal(result.ok, false);
    assert.match(result.text, /CUA 边车已退出/);
  }
  assert.deepEqual(requests(fixture.logPath), []);
  const restarted = await invokeTool(fixture.tools, "computer_windows", {});
  assert.equal(restarted.ok, true);
  assert.match(restarted.text, /1001 \| 记事本/);
  assert.equal(requests(fixture.logPath).length, 1);
});
