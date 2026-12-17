import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";

/**
 * 客户端冒烟：用最小 DOM 壳把 app.js 真跑一遍。
 *
 * 起因：删掉界面上的一些元素后，脚本里还留着 getElementById(...).textContent，
 * 一取到 null 就整页白屏。静态检查抓不到，必须真执行一次。
 */

const ROOT = process.cwd();
let lastSandbox: any = null;

function textOf(node: any): string {
  if (!node) return "";
  return `${node.textContent ?? ""}\n${(node.children ?? []).map(textOf).join("\n")}`;
}

function makeElement(tag: string): any {
  const element: any = {
    tag,
    id: "",
    className: "",
    _text: "",
    attributes: {} as Record<string, string>,
    dataset: {} as Record<string, string>,
    value: "",
    hidden: false,
    scrollTop: 0,
    scrollHeight: 0,
    style: {
      _values: {} as Record<string, string>,
      setProperty(name: string, value: string) {
        this._values[name] = String(value);
      },
      getPropertyValue(name: string) {
        return this._values[name] ?? "";
      },
    },
    children: [] as any[],
    _listeners: {} as Record<string, any[]>,
    append(...nodes: any[]) {
      this.children.push(...nodes);
    },
    appendChild(node: any) {
      this.children.push(node);
    },
    addEventListener(type: string, handler: any) {
      (this._listeners[type] ??= []).push(handler);
    },
    removeEventListener(type: string, handler: any) {
      const list = this._listeners[type] ?? [];
      this._listeners[type] = list.filter((item: any) => item !== handler);
    },
    setAttribute(name: string, value: string) {
      this.attributes[name] = value;
    },
    getAttribute(name: string) {
      return this.attributes[name] ?? null;
    },
    removeAttribute(name: string) {
      delete this.attributes[name];
    },
    scrollIntoView() {},
    remove() {},
    querySelectorAll(selector: string) {
      if (selector === "[data-i18n]") {
        return [...elements.values()].filter((element: any) => element.attributes?.["data-i18n"]);
      }
      if (selector === "[data-i18n-placeholder]") {
        return [...elements.values()].filter((element: any) => element.attributes?.["data-i18n-placeholder"]);
      }
      return [];
    },
    querySelector(selector: string) {
      const match = /^\[data-message-id="?(\d+)"?\]$/.exec(selector);
      if (!match) return null;
      const walk = (node: any): any => {
        if (node?.attributes?.["data-message-id"] === match[1]) return node;
        for (const child of node?.children ?? []) {
          const found = walk(child);
          if (found) return found;
        }
        return null;
      };
      return walk(this);
    },
  };
  Object.defineProperty(element, "textContent", {
    get() {
      return element._text;
    },
    set(value: string) {
      element._text = String(value);
      element.children.length = 0;
    },
  });
  return element;
}

function runClient(historyMessages?: any[], experienceMarkdown?: string, search = "", approvals?: any[], runtimeRunning = false): Map<string, any> {
  const html = readFileSync(join(ROOT, "src/server/static/index.html"), "utf8");
  const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((match) => match[1]);
  const inlineScripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  const ids = [...html.matchAll(/id="([^"]+)"/g)].map((match) => match[1]);
  const elements = new Map<string, any>();
  for (const id of ids) {
    const tag = new RegExp(`<[^>]*id="${id}"[^>]*>`).exec(html)?.[0] ?? "";
    const tagName = /^<([a-zA-Z0-9]+)/.exec(tag)?.[1] ?? "div";
    const element = makeElement(tagName.toLowerCase());
    element.id = id;
    for (const match of tag.matchAll(/data-i18n(?:-placeholder)?="([^"]+)"/g)) {
      element.attributes[match[0].startsWith("data-i18n-placeholder") ? "data-i18n-placeholder" : "data-i18n"] = match[1];
    }
    elements.set(id, element);
  }
  const document = {
    documentElement: makeElement("html"),
    addEventListener() {},
    removeEventListener() {},
    getElementById(id: string) {
      return elements.get(id) ?? null;
    },
    createElement(tag: string) {
      return makeElement(tag);
    },
    createTextNode(text: string) {
      return { textContent: String(text), children: [] as any[] };
    },
    querySelectorAll(selector: string) {
      if (selector === "[data-i18n]") {
        return [...elements.values()].filter((element: any) => element.attributes?.["data-i18n"]);
      }
      if (selector === "[data-i18n-placeholder]") {
        return [...elements.values()].filter((element: any) => element.attributes?.["data-i18n-placeholder"]);
      }
      return [];
    },
  };
  const responses: Record<string, unknown> = {
    "/api/characters": { characters: [{ name: "测试A", hasHistory: true }] },
    "/api/characters/%E6%B5%8B%E8%AF%95A/experience": {
      markdown: experienceMarkdown ?? "<!--_msg_0_-->",
      stats: { timelineCount: 1, topicCount: 0, documentCount: 0, recentCount: 2 },
    },
    "/api/characters/%E6%B5%8B%E8%AF%95A/history": {
      messages: historyMessages ?? [
        { role: "user", text: "你好", time: "2026-12-07 21:00:00" },
        { role: "assistant", text: "你好呀", time: "2026-12-07 21:00:01" },
      ],
    },
    "/api/approvals": { approvals: approvals ?? [] },
    "/api/plugins": {
      installed: [
        { id: "demo-plugin", name: "Demo 插件", version: "1.0.0", enabled: true },
      ],
      catalog: [
        { id: "word-count", name: "字数统计", version: "1.0.0", description: "在右下角显示字符数", source: "plugins/builtin/word-count" },
      ],
    },
    "/api/ui-plugins": {
      plugins: [
        { id: "ui", label: "界面增强", description: "主题与快捷键" },
        { id: "chat", label: "对话", description: "消息流与工具卡", note: "涉及核心" },
      ],
      core: [
        { id: "settings", label: "设置", description: "所有设置分区的入口，关闭后就没有设置页", core: true },
        { id: "experience", label: "经验文档", description: "摘要金字塔与归档", core: true },
        { id: "shice", label: "时策调度", description: "定时任务与错过补偿", core: true },
      ],
      capabilities: [
        { id: "ui:ui", label: "界面增强", level: "A", description: "主题与快捷键", usage: "设置里切换主题", dataImpact: "无", enabled: true, installed: true, note: "可直接兼容" },
        { id: "cap:shell", label: "Shell", level: "B", description: "命令执行", usage: "模型调用 execute_command", dataImpact: "可改工作区", enabled: true, installed: true, note: "需核心契约" },
        { id: "ui:experience", label: "经验文档", level: "C", description: "核心上下文", usage: "每轮自动渲染", dataImpact: "核心", enabled: true, installed: true, note: "核心" },
      ],
    },
    "/api/quota": {
      quota: {
        fetchedAt: "2026-12-09T00:00:00.000Z",
        models: [{ modelName: "general", weekly: { remainingPercent: 92 }, interval: { remainingPercent: 99 } }],
      },
    },
    "/api/metrics": { metrics: { turns: 3, toolCalls: 7, icp: 1234 } },
    "/api/files": { path: ".", entries: [{ name: "README.md", type: "file", size: 10 }, { name: "src", type: "directory" }] },
    "/api/files/content?path=README.md": { path: "README.md", text: "# 标题" },
    "/api/references?q=": {
      references: [
        { kind: "file", value: "README.md", label: "README.md" },
    { kind: "character", value: "测试A", label: "测试A" },
      ],
    },
    "/api/search?q=%E4%BD%A0%E5%A5%BD": { results: [{ character: "测试A", role: "user", id: 0, text: "你好" }] },
    "/api/schedule": {
      tasks: [{ id: "abc12345", characterName: "测试A", label: "提醒喝水", timestamps: ["2026-12-08 12:00:00"], firedIndices: [] }],
    },
    "/api/ipu-catalog": {
      catalog: [{ provider: "deepseek", ipus: [{ name: "v4-flash", model: "deepseek-v4-flash", caps: ["text"] }] }],
    },
    "/api/characters/%E6%B5%8B%E8%AF%95A/identity": { identity: { system_prompt: "你是测试A。", title: "测试头衔" } },
    "/api/characters/%E6%B5%8B%E8%AF%95A/runtime": { runtime: { provider: "deepseek", ipu: "v4-flash", temperature: 1, contextTokens: 1000 }, running: runtimeRunning },
    "/api/runtime": { runtime: { ipu: { configured: true, provider: "deepseek", ipu: "v4-flash", model: "m" } } },
    "/api/commands": {
      commands: [
        { name: "help", description: "列出可用命令", usage: "/help", scope: "ui" },
        { name: "model", description: "切换模型", usage: "/model [provider/ipu]", scope: "server" },
        { name: "clear", description: "清空输入框", usage: "/clear", scope: "ui" },
      ],
    },
  };
  const fetchStub = async (url: string, init?: any) => {
    const key = url.replace("http://localhost", "");
    const body = init?.method ? { ok: true } : (responses[key] ?? responses[key.split("?")[0]] ?? {});
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  };
  const sandbox: any = {
    document,
    window: {
      localStorage: { getItem: () => null, setItem: () => {} },
      location: { search },
      open: () => {},
      prompt: () => "修改后的内容",
      confirm: () => true,
      addEventListener() {},
      removeEventListener() {},
    },
    fetch: fetchStub,
    prompt: () => "修改后的内容",
    navigator: { clipboard: { writeText: async () => {} } },
    console,
    TextDecoder,
    setInterval: () => 0,
    clearInterval: () => {},
    URLSearchParams,
    AbortController,
    Set,
    Map,
    JSON,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Math,
    Date,
    Promise,
  };
  sandbox.window.document = document;
  vm.createContext(sandbox);
  for (const src of scripts) {
    const filePath = join(ROOT, "src/server/static", src.replace(/^\//, ""));
    new vm.Script(readFileSync(filePath, "utf8"), { filename: filePath }).runInContext(sandbox);
  }
  for (const inline of inlineScripts) {
    new vm.Script(inline).runInContext(sandbox);
  }
  lastSandbox = sandbox;
  return elements;
}

test("客户端冒烟：页面脚本能跑通，对话与标题都渲染出来", async () => {
  const elements = runClient();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(elements.get("conversation").children.length >= 1, "对话区应该有一轮");
  assert.match(textOf(elements.get("conversation")), /你好/);
  assert.equal(elements.get("current-name").textContent, "测试A");
    assert.match(elements.get("context-stats").textContent, /时间线摘要 1/);
});


test("客户端：纯工具调用的助手消息不会显示成空气泡", async () => {
  const elements = runClient([
    { role: "user", text: "归档一下", time: "2026-12-08 08:00:00" },
    {
      role: "assistant",
      text: "",
      time: "2026-12-08 08:00:01",
      toolCalls: [{ id: "call_1", name: "summarize_conversation", arguments: '{"time_ranges":[["2026-12-08 08:00:00","2026-12-08 08:00:01"]]}' }],
    },
    { role: "tool", text: "[OK] 已总结 1 条摘要", time: "2026-12-08 08:00:02", toolName: "summarize_conversation", toolCallId: "call_1" },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const joined = textOf(elements.get("conversation"));
  assert.match(joined, /工具 【summarize_conversation】/);
  assert.match(joined, /"time_ranges"/);
  assert.ok(joined.includes("归档一下"), "用户消息仍在");
});


test("客户端：助手气泡底部显示本轮分项智点", async () => {
  const elements = runClient([
    { role: "user", text: "你好", time: "2026-12-08 10:00:00" },
    {
      role: "assistant",
      text: "你好呀",
      time: "2026-12-08 10:00:01",
      usage: { inputIcp: 120, reasoningIcp: 30, answerIcp: 10, totalIcp: 160 },
    },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const text = textOf(elements.get("conversation"));
  assert.match(text, /输入 120 · 思考 30 · 回答 10 · 合计 160 智点/);
});

test("客户端：图片灯箱能打开、换图与关闭", async () => {
  const elements = runClient([
    {
      role: "user",
      text: "看图",
      time: "2026-12-08 10:00:00",
      attachments: [{ id: "img1", mime: "image/png", bytes: 10 }],
    },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const overlay = elements.get("image-lightbox")!;
  const image = elements.get("image-lightbox-image")!;
  assert.equal(overlay.hidden, true, "初始应隐藏");

  await lastSandbox.window.Jardias.hooks.chat.openImage("/api/library/img1");
  assert.equal(overlay.hidden, false);
  assert.equal(image.src, "/api/library/img1");

  await lastSandbox.window.Jardias.hooks.chat.openImage("/api/library/img2");
  assert.equal(image.src, "/api/library/img2", "再次打开应换图");

  lastSandbox.window.Jardias.hooks.chat.closeImage();
  assert.equal(overlay.hidden, true);
});


test("插件可启停：?plugins=characters,chat 时只挂载启用的插件", async () => {
  const elements = runClient(undefined, undefined, "?plugins=characters,chat");
  await new Promise((resolve) => setTimeout(resolve, 200));
  const hooks = lastSandbox.window.Jardias.hooks;
  assert.equal(typeof hooks["chat"], "object");
  assert.match(textOf(elements.get("conversation")), /你好/);
});

test("客户端：Markdown 渲染与代码块复制按钮", async () => {
  const elements = runClient([
    { role: "user", text: "看代码", time: "2026-12-08 11:00:00" },
    {
      role: "assistant",
      text: "**重点**：`add` 如下\n```ts\nconst a = 1;\n```\n- 一\n- 二",
      time: "2026-12-08 11:00:01",
    },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const text = textOf(elements.get("conversation"));
  assert.match(text, /重点/);
  assert.match(text, /const a = 1;/);
  const html = JSON.stringify(elements.get("conversation").children);
  assert.match(html, /code-block/);
  assert.match(html, /code-copy/);
});

test("客户端：Markdown 表格渲染成 table，而不是原始竖线文本", async () => {
  const elements = runClient([
    {
      id: 0,
      role: "assistant",
      text: "| 名称 | 数值 |\n| --- | --- |\n| 甲 | 1 |\n| 乙 | 2 |",
      time: "2026-12-08 18:40:00",
    },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const conversation = elements.get("conversation");
  const text = textOf(conversation);
  assert.match(text, /名称/);
  assert.match(text, /甲/);
  assert.match(text, /乙/);
  assert.match(JSON.stringify(conversation), /markdown-table/);
  assert.doesNotMatch(text, /\|\s*---/);
});


test("客户端：角色搜索过滤列表", async () => {
  const elements = runClient();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const hooks = lastSandbox.window.Jardias.hooks;
  hooks.characters.filter("测试");
  assert.equal(elements.get("character-list").children.length, 1);
  hooks.characters.filter("不存在");
  assert.equal(elements.get("character-list").children.length, 0);
});

test("客户端：设置面板能打开并填上模型与身份", async () => {
  const elements = runClient();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const hooks = lastSandbox.window.Jardias.hooks;
  await hooks.settings.toggle();
  const panel = elements.get("settings-panel");
  assert.equal(panel.hidden, false);
  const text = textOf(panel);
  assert.match(text, /智能基元/);
  assert.match(text, /deepseek\/v4-flash/);
  assert.equal(hooks.settings.values().title, "测试头衔");
  assert.equal(hooks.settings.values().ipu, "deepseek/v4-flash");
  await hooks.settings.toggle();
  assert.equal(panel.hidden, true);
});

test("客户端：设置面板顶部有全局偏好（主题/语言/图片清晰度）", async () => {
  const elements = runClient();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const hooks = lastSandbox.window.Jardias.hooks;
  await hooks.settings.toggle();
  const text = textOf(elements.get("settings-panel"));
  assert.match(text, /偏好/);
  assert.match(text, /主题/);
  assert.match(text, /保存偏好/);
  assert.match(text, /跟随系统/);
  assert.match(text, /图片清晰度/);
  assert.match(text, /快捷键/);
  assert.match(text, /发送/);
  assert.match(text, /关闭 \/ Esc/);
  assert.match(text, /只对「测试A」覆盖/, "选中角色时默认是角色覆盖");
  assert.match(text, /恢复全局/, "角色覆盖可以单项恢复全局");
});

test("客户端：斜杠命令能预览、执行并给出状态", async () => {
  const elements = runClient();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const hooks = lastSandbox.window.Jardias.hooks;
  assert.deepEqual(hooks.chat.commands(), ["help", "model", "clear"]);
  assert.deepEqual(hooks.chat.previewCommands("he"), ["help"]);

  const status = elements.get("composer-status")!;
  const help = await hooks.chat.runCommand("/help");
  assert.equal(help.ok, true);
  assert.match(status.textContent, /\/help/);

  elements.get("message-input")!.value = "/clear";
  const cleared = await hooks.chat.runCommand("/clear");
  assert.equal(cleared.ok, true);
  assert.equal(elements.get("message-input")!.value, "");

  const switched = await hooks.chat.runCommand("/model deepseek/v4-flash");
  assert.equal(switched.ok, true);
  assert.match(status.textContent, /已切到 deepseek\/v4-flash/);

  const missing = await hooks.chat.runCommand("/model");
  assert.equal(missing.ok, false);
  const unknown = await hooks.chat.runCommand("/nope");
  assert.equal(unknown.ok, false);
  assert.match(status.textContent, /未知命令/);
});

test("客户端：快捷键按组合键匹配（Mod/平台键与 Esc）", async () => {
  runClient();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const hooks = lastSandbox.window.Jardias.hooks;
  const shortcuts = hooks.ui.shortcuts();
  assert.equal(shortcuts.send, "Mod+Enter");
  assert.equal(shortcuts.close, "Escape");
  assert.equal(shortcuts.focusSearch, "Mod+K");
  const eventOf = (patch: Record<string, unknown>) => ({
    key: "Enter",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    preventDefault() {},
    ...patch,
  });
  assert.equal(hooks.ui.matchShortcut(eventOf({ ctrlKey: true })), "send");
  assert.equal(hooks.ui.matchShortcut(eventOf({ metaKey: true })), "send", "Mac 的 Cmd 也算 Mod");
  assert.equal(hooks.ui.matchShortcut(eventOf({ key: "Escape" })), "close");
  assert.equal(hooks.ui.matchShortcut(eventOf({ key: "Enter" })), null, "没有修饰键不匹配");
  assert.equal(hooks.ui.matchShortcut(eventOf({ key: "k", ctrlKey: true })), "focusSearch");

  const updated = hooks.ui.setShortcuts({ send: "Ctrl+Enter" });
  assert.equal(updated.send, "Ctrl+Enter");
  assert.equal(hooks.ui.matchShortcut(eventOf({ key: "Enter", ctrlKey: true })), "send");
  assert.equal(hooks.ui.matchShortcut(eventOf({ key: "Enter", metaKey: true })), null, "改成 Ctrl 后 Cmd 不再匹配");
});

test("客户端：插件可以注册自己的设置分区", async () => {
  const elements = runClient();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const node = lastSandbox.document.createElement("p");
  node.textContent = "插件设置区：示例";
  const unregister = lastSandbox.window.Jardias.registerSettingsSection("demo", () => node);
  await lastSandbox.window.Jardias.hooks.settings.toggle();
  assert.match(textOf(elements.get("settings-panel")), /插件设置区：示例/);
  unregister();
  await lastSandbox.window.Jardias.hooks.settings.toggle();
  await lastSandbox.window.Jardias.hooks.settings.toggle();
  assert.doesNotMatch(textOf(elements.get("settings-panel")), /插件设置区：示例/, "注销后不再渲染");
});

test("客户端：服务端搜索结果渲染成搜索卡", async () => {
  runClient();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const node = lastSandbox.window.Jardias.hooks.chat.renderSearch([
    { query: "上海天气", results: [{ title: "天气页", url: "https://example.com/weather" }] },
  ]);
  const text = textOf(node);
  assert.match(text, /联网搜索/);
  assert.match(text, /上海天气/);
  assert.match(text, /天气页/);
});



test("客户端：消息编辑入口会 PATCH 并刷新", async () => {
  const elements = runClient([
    { id: 0, role: "user", text: "原话", time: "2026-12-08 12:00:00" },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const hooks = lastSandbox.window.Jardias.hooks;
  await hooks.chat.editMessage(0, "原话");
  assert.ok(textOf(elements.get("conversation")).length > 0);
});

test("客户端：停止按钮对应的 hook 存在", async () => {
  runClient();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const hooks = lastSandbox.window.Jardias.hooks;
  assert.equal(typeof hooks.chat.stopGeneration, "function");
});

test("客户端：后台回合运行时也显示停止按钮", async () => {
  const elements = runClient(undefined, undefined, "", undefined, true);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(elements.get("stop-button").hidden, false);
});

test("客户端：指标页与时策页能渲染", async () => {
  const elements = runClient();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const hooks = lastSandbox.window.Jardias.hooks;
  await hooks.pages.loadMetrics();
  const panel = elements.get("page-panel");
  assert.equal(panel.hidden, false);
  assert.equal(panel.children[0]?.className, "panel-head");
  assert.equal(panel.children[0]?.children[1]?.className, "panel-close");
  assert.match(textOf(panel), /对话轮次/);
  assert.match(textOf(panel), /模型调用/);
  assert.match(textOf(panel), /累计智点/);
  await hooks.pages.loadSchedule();
  assert.match(textOf(panel), /提醒喝水/);
  assert.match(textOf(panel), /取消/);
});

test("客户端：文件树与文件查看", async () => {
  const elements = runClient();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const hooks = lastSandbox.window.Jardias.hooks;
  await hooks.files.openPath(".");
  const panel = elements.get("files-panel");
  assert.equal(panel.hidden, false);
  assert.equal(panel.children[0]?.className, "panel-head");
  assert.equal(panel.children[0]?.children[1]?.className, "panel-close");
  assert.match(textOf(panel), /README\.md/);
  await hooks.files.openFile("README.md");
  assert.equal(hooks.files.currentFile().text, "# 标题");
});

test("客户端：全局搜索展示结果", async () => {
  const elements = runClient();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const hooks = lastSandbox.window.Jardias.hooks;
  await hooks.search.search("你好");
  const panel = elements.get("search-panel");
  assert.match(textOf(panel), /测试A/);
  assert.match(textOf(panel), /你好/);
});



test("客户端：长历史只渲染最近 200 条，可展开更早", async () => {
  const messages = Array.from({ length: 250 }, (_, index) => ({
    id: index,
    role: index % 2 === 0 ? "user" : "assistant",
    text: `第 ${index} 条`,
    time: "2026-12-08 12:00:00",
  }));
  const elements = runClient(messages);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const conversation = elements.get("conversation");
  assert.equal(conversation.children.length, 101);
  assert.match(textOf(conversation), /显示更早的 50 条/);
  lastSandbox.window.Jardias.hooks.chat.loadEarlier();
  assert.equal(conversation.children.length, 125);
});

test("客户端：用户向上滚动后不自动跟随，回到底部才恢复", async () => {
  const messages = [
    { id: 0, role: "user", text: "第一条", time: "2026-12-09 10:00:00" },
    { id: 1, role: "assistant", text: "第二条", time: "2026-12-09 10:00:01" },
    { id: 2, role: "user", text: "第三条", time: "2026-12-09 10:00:02" },
  ];
  const elements = runClient(messages);
  await new Promise((resolve) => setTimeout(resolve, 120));
  const conversation = elements.get("conversation");
  conversation.scrollHeight = 1000;
  conversation.clientHeight = 300;
  conversation.scrollTop = 700;

  // 用户向上滚动：离开底部，关闭跟随。
  conversation.scrollTop = 300;
  for (const handler of conversation._listeners.scroll ?? []) handler();
  conversation.scrollHeight = 1200;
  const hooks = lastSandbox.window.Jardias.hooks.chat;
  hooks.renderConversation(messages);
  assert.equal(conversation.scrollTop, 300, "向上滚动后，重渲染不能把视图拉回底部");

  // 用户回到底部：恢复跟随。
  conversation.scrollTop = conversation.scrollHeight - conversation.clientHeight;
  for (const handler of conversation._listeners.scroll ?? []) handler();
  conversation.scrollHeight = 1500;
  hooks.renderConversation(messages);
  assert.equal(conversation.scrollTop, 1500, "回到底部后，新内容应再次跟随");
});

test("客户端：主题切换会写到 documentElement 并持久化", async () => {
  runClient(undefined, undefined, "?plugins=ui");
  await new Promise((resolve) => setTimeout(resolve, 50));
  const hooks = lastSandbox.window.Jardias.hooks;
  assert.equal(hooks.ui.currentTheme(), "light");
  const next = hooks.ui.toggleTheme();
  assert.equal(next, "dark");
  assert.equal(lastSandbox.document.documentElement.dataset.theme, "dark");
});


test("客户端：?lang=en 切换界面文案，语言按钮可切回中文", async () => {
  const elements = runClient(undefined, undefined, "?lang=en");
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(elements.get("settings-toggle").textContent, "Settings");
  assert.equal(elements.get("send-button").textContent, "Send");
  lastSandbox.window.Jardias.hooks.ui.toggleLanguage();
  assert.equal(elements.get("settings-toggle").textContent, "設定", "第二次切到日文");
  lastSandbox.window.Jardias.hooks.ui.toggleLanguage();
  assert.equal(elements.get("settings-toggle").textContent, "設定", "第三次切到繁体");
  lastSandbox.window.Jardias.hooks.ui.toggleLanguage();
  assert.equal(elements.get("settings-toggle").textContent, "设置");
  assert.equal(elements.get("send-button").textContent, "发送");
});



test("客户端：轮询重复送同一批历史不会产生重复气泡", async () => {
  const messages = [
    { id: 0, role: "user", text: "你好", time: "2026-12-08 14:00:00" },
    { id: 1, role: "assistant", text: "你好呀", time: "2026-12-08 14:00:01" },
  ];
  const elements = runClient(messages);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const conversation = elements.get("conversation");
  assert.equal(conversation.children.length, 1);

  lastSandbox.window.Jardias.emit("history:updated", { messages });
  assert.equal(conversation.children.length, 1);

  const next = [...messages, { id: 2, role: "user", text: "再说一句", time: "2026-12-08 14:00:02" }];
  lastSandbox.window.Jardias.emit("history:updated", { messages: next });
  assert.equal(conversation.children.length, 2);
});


test("角色列表：置顶与删除入口可用", async () => {
  runClient();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const hooks = lastSandbox.window.Jardias.hooks;
  assert.equal(typeof hooks.characters.togglePin, "function");
  await hooks.characters.togglePin("测试A", true);
  await hooks.characters.deleteCharacter("测试A");
  assert.ok(lastSandbox.window.Jardias.state.characters.length >= 1);
});


test("客户端：输入框是 textarea，回车发送/Shift+Enter 换行由键盘事件处理", async () => {
  const elements = runClient();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(elements.get("message-input").tag, "textarea");
});

test("客户端：每个气泡都有纯文本和 Markdown 两个复制按钮", async () => {
  const elements = runClient([
    { id: 0, role: "user", text: "**加粗** 的用户消息", time: "2026-12-08 18:00:00" },
    { id: 1, role: "assistant", text: "# 标题\n\n正文", time: "2026-12-08 18:00:01" },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const conversation = elements.get("conversation");
  const plain = JSON.stringify(conversation).match(/"data-copy":"plain"/g) ?? [];
  const markdown = JSON.stringify(conversation).match(/"data-copy":"markdown"/g) ?? [];
  assert.equal(plain.length, 2);
  assert.equal(markdown.length, 2);
  assert.match(textOf(conversation), /复制 MD/);
  const plainText = lastSandbox.window.Jardias.hooks.chat.plainText("# 标题\n\n第一段\n\n- 甲\n- 乙");
  assert.equal(plainText, "标题\n\n第一段\n\n- 甲\n- 乙");
});

test("客户端：跨角色消息与回复在同一窗口可见", async () => {
  const elements = runClient([
    { id: 0, role: "user", text: "跟测试员1打个招呼", time: "2026-12-08 15:20:00" },
    {
      id: 1,
      role: "assistant",
      text: "",
      time: "2026-12-08 15:20:01",
      toolCalls: [{ id: "call_1", name: "send_to_character", arguments: '{"target":"测试员1","message":"你好，我是测试员2"}' }],
    },
    {
      id: 2,
      role: "tool",
      text: "[来自 测试员1 的回复]\n\n你好测试员2，收到。",
      time: "2026-12-08 15:20:03",
      toolName: "send_to_character",
      toolCallId: "call_1",
    },
    { id: 3, role: "user", text: "[来自 测试员1 的消息]\n\n再聊一句", time: "2026-12-08 15:20:05" },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const text = textOf(elements.get("conversation"));
  assert.match(text, /对 测试员1 说：/);
  assert.match(text, /你好，我是测试员2/);
  assert.match(text, /测试员1/);
  assert.match(text, /你好测试员2，收到/);
  assert.match(text, /再聊一句/);
});


test("客户端：时策触发的用户消息按工具样式渲染，不显示成用户气泡", async () => {
  const elements = runClient([
    {
      id: 0,
      role: "system_trigger",
      text: "[时策任务 | 第 1/10 个 | 剩余 9]\n说一颗糖果",
      time: "2026-12-08 15:20:00",
    },
    {
      id: 1,
      role: "user",
      text: "【时策任务触发 15:20:00】\n本次行动：说一颗糖果\n【本次为第 1 项 时策任务，共10项，没有错过的任务，剩余 9项】",
      time: "2026-12-08 15:20:00",
    },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const conversation = elements.get("conversation");
  const html = JSON.stringify(conversation);
  assert.match(html, /turn-process/, "时策触发应进入过程区");
  assert.doesNotMatch(html, /role-user/, "不应有用户气泡");
  assert.match(textOf(conversation), /时策/);
});



test("客户端：助手消息带 reasoning 时渲染可折叠思考卡片", async () => {
  const elements = runClient([
    { id: 0, role: "user", text: "想个办法", time: "2026-12-08 16:00:00" },
    {
      id: 1,
      role: "assistant",
      text: "办法如下。",
      time: "2026-12-08 16:00:01",
      reasoning: "先看约束，再给方案。",
    },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const text = textOf(elements.get("conversation"));
  assert.match(text, /思考/);
  assert.match(text, /先看约束，再给方案/);
  assert.match(text, /办法如下/);
});

test("客户端：工具卡参数不会显示成 [object Object]", async () => {
  const elements = runClient([
    {
      id: 0,
      role: "assistant",
      text: "",
      time: "2026-12-08 16:20:00",
      toolCalls: [{ id: "call_1", name: "shice_schedule_add", arguments: '{"message":"你好","count":2}' }],
    },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const text = textOf(elements.get("conversation"));
  assert.doesNotMatch(text, /\[object Object\]/);
  assert.match(text, /"message": "你好"/);
});

test("客户端：多次跨角色往返按真实顺序交错，不把过程全堆到回复前", async () => {
  const elements = runClient([
    { id: 0, role: "user", text: "给测试员1打个招呼", time: "2026-12-08 17:30:00" },
    {
      id: 1,
      role: "assistant",
      text: "",
      reasoning: "先发第一条。",
      time: "2026-12-08 17:30:01",
      toolCalls: [{ id: "c1", name: "send_to_character", arguments: '{"target":"测试员1","message":"第一声问候"}' }],
    },
    {
      id: 2,
      role: "tool",
      text: "[来自 测试员1 的回复]\n\n第一声回复",
      time: "2026-12-08 17:30:02",
      toolName: "send_to_character",
      toolCallId: "c1",
    },
    {
      id: 3,
      role: "assistant",
      text: "",
      time: "2026-12-08 17:30:03",
      toolCalls: [{ id: "c2", name: "send_to_character", arguments: '{"target":"测试员1","message":"第二声问候"}' }],
    },
    {
      id: 4,
      role: "tool",
      text: "[来自 测试员1 的回复]\n\n第二声回复",
      time: "2026-12-08 17:30:04",
      toolName: "send_to_character",
      toolCallId: "c2",
    },
    { id: 5, role: "assistant", text: "都打完了。", time: "2026-12-08 17:30:05" },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const text = textOf(elements.get("conversation"));
  const positions = ["第一声问候", "第一声回复", "第二声问候", "第二声回复", "都打完了。"].map((needle) => text.indexOf(needle));
  for (const position of positions) assert.ok(position >= 0, "每段都应渲染");
  for (let index = 1; index < positions.length; index += 1) {
    assert.ok(positions[index] > positions[index - 1], "顺序必须与真实发生顺序一致");
  }
});

test("客户端：历史里的服务端搜索结果刷新后仍显示检索词与链接", async () => {
  const elements = runClient([
    { id: 0, role: "user", text: "查一下天气", time: "2026-12-08 18:00:00" },
    {
      id: 1,
      role: "assistant",
      text: "今天有雨。",
      time: "2026-12-08 18:00:05",
      serverSearches: [
        { query: "上海天气", results: [{ title: "天气页", url: "https://example.com/weather" }] },
      ],
    },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const text = textOf(elements.get("conversation"));
  assert.match(text, /联网搜索/);
  assert.match(text, /上海天气/);
  assert.match(text, /天气页/);
});

test("客户端：提问卡渲染问题与候选答案", async () => {
  const elements = runClient();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const node = lastSandbox.window.Jardias.hooks.chat.renderAsk({
    id: "ask-1",
    question: "选哪个？",
    options: ["A", "B"],
    multiple: true,
  });
  const text = textOf(node);
  assert.match(text, /选哪个？/);
  assert.match(text, /A/);
  assert.match(text, /B/);
  assert.ok(elements.get("conversation"));
});

test("客户端：交付物卡渲染标题与下载链接", async () => {
  runClient();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const node = lastSandbox.window.Jardias.hooks.chat.renderDeliverable({
    id: "deliverable-1",
    title: "报告",
    kind: "document",
    path: "report.md",
  });
  const text = textOf(node);
  assert.match(text, /交付物/);
  assert.match(text, /报告/);
  assert.match(text, /下载/);
  assert.match(node.children.find((child: any) => child.tag === "a")?.href ?? "", /\/api\/deliverables\/deliverable-1\/download/);
});

test("客户端：@ 引用菜单列出文件与角色", async () => {
  const elements = runClient();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const items = await lastSandbox.window.Jardias.hooks.chat.previewReferences("");
  assert.equal(items.length, 2);
  assert.equal(items[0].kind, "file");
  assert.equal(items[1].kind, "character");
  const text = textOf(elements.get("reference-menu"));
  assert.match(text, /README\.md/);
  assert.match(text, /测试A/);
});

test("客户端：助手气泡有朗读按钮", async () => {
  const elements = runClient([
    { id: 0, role: "user", text: "讲个笑话", time: "2026-12-08 18:00:00" },
    { id: 1, role: "assistant", text: "从前有座山。", time: "2026-12-08 18:00:05" },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.match(textOf(elements.get("conversation")), /朗读/);
});

test("客户端：顶栏显示额度百分比，低额度高亮", async () => {
  const elements = runClient();
  await new Promise((resolve) => setTimeout(resolve, 150));
  const badge = elements.get("quota-badge");
  assert.match(String(badge.textContent), /周 92% · 5h 99%/);
  assert.equal(badge.hidden, false);
});

test("客户端：思考展示五档，仅最终答案隐藏过程", async () => {
  const messages = [
    { id: 0, role: "user", text: "算一下", time: "2026-12-09 10:00:00" },
    { id: 1, role: "assistant", text: "答案是 42。", reasoning: "先乘后加，很长的思考过程。", time: "2026-12-09 10:00:01" },
  ];
  const elements = runClient(messages);
  await new Promise((resolve) => setTimeout(resolve, 120));
  const hooks = lastSandbox.window.Jardias.hooks.chat;
  assert.equal(hooks.thinkingMode(), "compact");
  assert.equal(hooks.setThinkingMode("final"), true);
  hooks.renderConversation(messages);
  let text = textOf(elements.get("conversation"));
  assert.match(text, /答案是 42/);
  assert.doesNotMatch(text, /先乘后加/);
  assert.doesNotMatch(text, /思考/);

  hooks.setThinkingMode("compact");
  hooks.renderConversation(messages);
  text = textOf(elements.get("conversation"));
  assert.match(text, /先乘后加/);
  hooks.setThinkingMode("full");
  assert.equal(hooks.thinkingMode(), "full");
});

test("客户端：上下文占用条按百分比显示（用最后一次请求的 token，不是累计值）", async () => {
  const elements = runClient([
    { id: 0, role: "user", text: "问题", time: "2026-12-09 10:00:00" },
    {
      id: 1,
      role: "assistant",
      text: "回答",
      time: "2026-12-09 10:00:01",
      // inputTokens 是这一回合多次调用的累计值（会把历史重复计），contextTokens 才是真实上下文。
      usage: { inputIcp: 1, reasoningIcp: 0, answerIcp: 1, totalIcp: 2, inputTokens: 310242, contextTokens: 500, cachedContextTokens: 400 },
    },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const ring = elements.get("context-ring");
  assert.equal(ring.hidden, false);
  assert.equal(ring.style.getPropertyValue("--context-fill"), "50%");
  assert.equal(ring.style.getPropertyValue("--context-cached"), "40%");
  const usage = elements.get("context-usage");
  assert.equal(usage.hidden, false);
  assert.match(usage.textContent, /本轮上下文占用：500\/1k/);
  assert.match(usage.title, /50%/);
  assert.match(usage.title, /缓存命中 400/);
});

test("客户端：旧历史没有 contextTokens 时退回最后一个工具轮的输入 token", async () => {
  const elements = runClient([
    { id: 0, role: "user", text: "问题", time: "2026-12-09 10:00:00" },
    {
      id: 1,
      role: "assistant",
      text: "",
      time: "2026-12-09 10:00:01",
      toolCalls: [{ name: "read_file", arguments: '{"path":"a.ts"}' }],
      usage: { inputIcp: 1, reasoningIcp: 0, answerIcp: 1, totalIcp: 2, inputTokens: 500, cachedInputTokens: 300 },
    },
    { id: 2, role: "tool", text: "文件内容", time: "2026-12-09 10:00:01", toolName: "read_file", toolCallId: "call_1" },
    {
      id: 3,
      role: "assistant",
      text: "回答",
      time: "2026-12-09 10:00:02",
      // 旧历史只存了累计值；不能拿它算占比。
      usage: { inputIcp: 1, reasoningIcp: 0, answerIcp: 1, totalIcp: 2, inputTokens: 310242 },
    },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const ring = elements.get("context-ring");
  assert.equal(ring.style.getPropertyValue("--context-fill"), "50%");
  assert.equal(ring.style.getPropertyValue("--context-cached"), "30%");
  assert.match(elements.get("context-usage").textContent, /500/);
});

test("客户端：切到空历史的新角色时清空顶栏上下文占用", async () => {
  const elements = runClient([
    { id: 0, role: "user", text: "问题", time: "2026-12-09 10:00:00" },
    {
      id: 1,
      role: "assistant",
      text: "回答",
      time: "2026-12-09 10:00:01",
      usage: { inputIcp: 1, reasoningIcp: 0, answerIcp: 1, totalIcp: 2, inputTokens: 500, contextTokens: 500 },
    },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const hooks = lastSandbox.window.Jardias.hooks.chat;
  assert.equal(elements.get("context-usage").hidden, false);
  hooks.renderConversation([]);
  assert.equal(elements.get("context-usage").hidden, true);
  assert.equal(elements.get("context-ring").hidden, true);
});

test("客户端：审批渲染成行内卡片，同回合多项合并、理由与范围可见", async () => {
  const index = "E:\\Code\\AIProjects\\Jardias3\\src\\server\\static\\index.html";
  const chat = "E:\\Code\\AIProjects\\Jardias3\\src\\server\\static\\plugins\\chat.js";
  const elements = runClient(
    [
      { id: 0, role: "user", text: "把附件按钮合并", time: "2026-12-09 10:00:00" },
      {
        id: 1,
        role: "assistant",
        // 新交互：正文可以为空，解释放在工具参数 `_why` 里。
        text: "",
        time: "2026-12-09 10:00:01",
        toolCalls: [
          {
            name: "patch_file",
            arguments: JSON.stringify({ path: index, _why: "把两个附件按钮合并成一个菜单，只改 composer 区域。" }),
          },
          {
            name: "patch_file",
            arguments: JSON.stringify({ path: chat, _why: "把两个附件按钮合并成一个菜单，只改 composer 区域。" }),
          },
        ],
      },
      { id: 2, role: "tool", text: `已提交审批 approval-1：写入 ${index}（100 字符）\n批准后才会执行。`, time: "2026-12-09 10:00:01", toolName: "patch_file", toolCallId: "call-1" },
      { id: 3, role: "tool", text: `已提交审批 approval-2：写入 ${chat}（200 字符）\n批准后才会执行。`, time: "2026-12-09 10:00:01", toolName: "patch_file", toolCallId: "call-2" },
      { id: 4, role: "assistant", text: "审批卡已经弹出，编号 approval-1，等你批准。", time: "2026-12-09 10:00:02" },
      { id: 5, role: "user", text: "【审批驳回】这条只给模型看", time: "2026-12-09 10:00:03", hidden: true },
    ],
    undefined,
    "",
    [
      { id: "approval-1", characterName: "测试A", toolName: "patch_file", summary: `写入 ${index}（100 字符）`, status: "pending", createdAt: "2026-12-09 10:00:01" },
      { id: "approval-2", characterName: "测试A", toolName: "patch_file", summary: `写入 ${chat}（200 字符）`, status: "pending", createdAt: "2026-12-09 10:00:01" },
    ],
  );
  await new Promise((resolve) => setTimeout(resolve, 250));
  const joined = textOf(elements.get("conversation"));
  assert.match(joined, /审批申请/);
  assert.match(joined, /为什么做：把两个附件按钮合并成一个菜单，只改 composer 区域。/);
  assert.match(joined, /2 项操作/);
  assert.match(joined, /涉及目录：/);
  assert.match(joined, /批准全部/);
  assert.match(joined, /驳回全部/);
  assert.doesNotMatch(joined, /工具 \d+ 次/, "审批工具不应生成空的过程卡");
  assert.equal((joined.match(/审批申请/g) ?? []).length, 1, "同一动作只能有一张审批卡");
  // 解释只留在卡里；"审批卡已弹出"之类的回执不渲染。
  assert.doesNotMatch(joined, /审批卡已经弹出/);
  assert.doesNotMatch(joined, /只给模型看/);
});

test("客户端：四语言切换（日 / 繁）", async () => {
  runClient(undefined, undefined, "?lang=ja");
  assert.equal(lastSandbox.window.JardiasI18n.currentLang(), "ja");
  assert.equal(lastSandbox.window.JardiasI18n.t("send"), "送信");
  runClient(undefined, undefined, "?lang=zh-TW");
  assert.equal(lastSandbox.window.JardiasI18n.currentLang(), "zh-TW");
  assert.equal(lastSandbox.window.JardiasI18n.t("send"), "傳送");
});

test("客户端：设置面板改为分区导航 + 卡片布局", async () => {
  const elements = runClient();
  await new Promise((resolve) => setTimeout(resolve, 120));
  const hooks = lastSandbox.window.Jardias.hooks;
  await hooks.settings.toggle();
  await new Promise((resolve) => setTimeout(resolve, 120));
  const panel = elements.get("settings-panel");
  const text = textOf(panel);
  assert.match(text, /通用与偏好/);
  assert.match(text, /模型与采样/);
  assert.match(text, /身份/);
  assert.match(text, /提示音/);
  // 导航按钮 + 卡片都在面板内。
  const nav = panel.children.find((child: any) => child.className === "settings-nav");
  assert.ok(nav, "应有分区导航");
  assert.ok(nav.children.length >= 5, "导航至少包含通用/快捷键/模型/身份/插件");
  const body = panel.children.find((child: any) => child.className === "settings-body");
  assert.ok(body, "应有滚动内容区");
  const cards = body.children.filter((child: any) => child.className === "settings-card");
  assert.ok(cards.length >= 5, `设置卡片应分开渲染，实际 ${cards.length}`);
  assert.equal(hooks.settings.values().title, "测试头衔");
});

test("客户端：插件管理只保留「更多」入口，设置里只留提示音", async () => {
  const elements = runClient();
  await new Promise((resolve) => setTimeout(resolve, 120));
  await lastSandbox.window.Jardias.hooks.settings.toggle();
  await new Promise((resolve) => setTimeout(resolve, 150));
  const text = textOf(elements.get("settings-panel"));
  assert.match(text, /回复完成提示音/);
  assert.match(text, /权限卡片提示音/);
  assert.doesNotMatch(text, /能力目录/);
  assert.doesNotMatch(text, /插件市场/);
});

test("客户端：内置插件可运行时卸载/重新挂载", async () => {
  const elements = runClient([
    { id: 0, role: "user", text: "插件拔插测试", time: "2026-12-09 09:00:00" },
    { id: 1, role: "assistant", text: "已挂载", time: "2026-12-09 09:00:01" },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const api = lastSandbox.window.Jardias;
  const hooks = api.hooks;
  assert.equal(typeof hooks.chat, "object");
  assert.match(textOf(elements.get("conversation")), /插件拔插测试/);

  assert.equal(await api.setPluginEnabled("chat", false), true);
  assert.equal(typeof hooks.chat, "undefined", "卸载后 hook 应移除");
  assert.equal(textOf(elements.get("conversation")).trim(), "", "卸载时应清空对话区");
  assert.equal(api.mountedPluginIds().includes("chat"), false);

  assert.equal(await api.setPluginEnabled("chat", true), true);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(typeof hooks.chat, "object", "重新挂载后 hook 应回来");
  assert.match(textOf(elements.get("conversation")), /插件拔插测试/, "重新挂载后应补发历史");
  assert.equal(api.mountedPluginIds().includes("chat"), true);
});

test("客户端：插件反复拔插不会重复绑定监听器", async () => {
  const elements = runClient();
  await new Promise((resolve) => setTimeout(resolve, 150));
  const api = lastSandbox.window.Jardias;
  const marketToggle = elements.get("plugins-toggle");
  const input = elements.get("message-input");
  const count = (element: any, type: string) => (element._listeners[type] ?? []).length;

  assert.equal(count(marketToggle, "click"), 1);
  await api.setPluginEnabled("plugin-market", false);
  assert.equal(count(marketToggle, "click"), 0, "卸载后应移除按钮监听");
  await api.setPluginEnabled("plugin-market", true);
  assert.equal(count(marketToggle, "click"), 1, "重新挂载后只应有一份监听");

  const before = count(input, "input");
  await api.setPluginEnabled("chat", false);
  assert.equal(count(input, "input"), 0, "chat 卸载后应移除输入监听");
  await api.setPluginEnabled("chat", true);
  assert.equal(count(input, "input"), before, "chat 重新挂载后监听数不应累加");
});
