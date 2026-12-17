/**
 * Windows CUA：通过 Python 边车操作桌面（uiautomation + pyautogui）。
 * 可选依赖；不随核心启动。
 */

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import type { ToolDefinition } from "../tool/registry.ts";

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export interface CuaToolsOptions {
  screenshotDirectory: string;
  /** 每次调用按角色解析操作模式；不提供时默认前台（允许真实鼠标键盘）。 */
  modeFor?: (characterName: string) => CuaMode;
  /** Python 解释器；默认取 CUA_PYTHON，再退回到本机默认路径。 */
  python?: string;
  /** 边车脚本；默认 <cwd>/scripts/cua_bridge.py。 */
  script?: string;
  /** 追加在脚本后的启动参数。 */
  args?: string[];
  /** 单次请求超时；默认 30000ms。 */
  timeoutMs?: number;
  /** timeoutMs 的别名。 */
  timeout?: number;
}

export type CuaMode = "foreground" | "background";

const DEFAULT_PYTHON = "D:\\B\\Python3.10\\python.exe";
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_ELEMENTS_LIMIT = 5000;
const MAX_DEPTH_LIMIT = 100;

interface OptionalWindow {
  window?: string;
  handle?: number;
}

export function createCuaTools(options: CuaToolsOptions): ToolDefinition[] {
  const python = options.python ?? process.env.CUA_PYTHON ?? DEFAULT_PYTHON;
  const script = options.script ?? join(process.cwd(), "scripts", "cua_bridge.py");
  const extraArgs = [...(options.args ?? [])];
  const timeoutMs = options.timeoutMs ?? options.timeout ?? DEFAULT_TIMEOUT_MS;
  function modeOf(context: { characterName: string }): CuaMode {
    return options.modeFor?.(context.characterName) ?? "foreground";
  }
  function backgroundRefusal(tool: string): { ok: false; text: string } {
    return {
      ok: false,
      text: `当前是后台模式：${tool} 需要真实鼠标/键盘或改变前台窗口，已拒绝。请改用 computer_ax + computer_click_element / computer_type_element，或在设置 → 电脑操作里切到前台模式。`,
    };
  }
  let child: ReturnType<typeof spawn> | null = null;
  let pending: Pending[] = [];

  function failPending(message: string): void {
    for (const current of pending) {
      clearTimeout(current.timer);
      current.reject(new Error(message));
    }
    pending = [];
  }

  function ensure(): void {
    if (child) return;
    const spawned = spawn(python, [script, ...extraArgs], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    child = spawned;
    const lines = createInterface({ input: spawned.stdout! });
    lines.on("line", (line) => {
      const current = pending.shift();
      if (!current) return;
      clearTimeout(current.timer);
      try {
        current.resolve(JSON.parse(line));
      } catch (error) {
        current.reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    spawned.stderr!.on("data", () => {
      // 保留给错误信息；不打断协议。
    });
    spawned.stdin!.on("error", () => {
      // 写失败通常说明边车已退出，由 exit/error 事件统一收尾。
    });
    spawned.on("error", (error) => {
      if (child !== spawned) return;
      child = null;
      failPending(`CUA 边车启动失败：${error.message}`);
    });
    spawned.on("exit", () => {
      if (child !== spawned) return;
      child = null;
      failPending("CUA 边车已退出");
    });
  }

  async function call(command: string, params: Record<string, unknown> = {}): Promise<any> {
    ensure();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = pending.findIndex((item) => item.timer === timer);
        if (index !== -1) pending.splice(index, 1);
        reject(new Error(`CUA 调用超时（${timeoutMs}ms）`));
      }, timeoutMs);
      pending.push({ resolve, reject, timer });
      try {
        child!.stdin!.write(`${JSON.stringify({ command, params })}\n`);
      } catch (error) {
        clearTimeout(timer);
        const index = pending.findIndex((item) => item.timer === timer);
        if (index !== -1) pending.splice(index, 1);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  function bridgeFailure(error: unknown): { ok: false; text: string } {
    return { ok: false, text: error instanceof Error ? error.message : String(error) };
  }

  function resultOf(value: any): { ok: boolean; text: string } {
    if (value?.ok) {
      const windowNote = value?.window?.title ? `（窗口：${value.window.title}）` : "";
      if (value.path) return { ok: true, text: `截图已保存：${value.path}（${value.width}x${value.height}）${windowNote}` };
      return { ok: true, text: `完成：${JSON.stringify(value)}` };
    }
    return { ok: false, text: String(value?.error ?? "CUA 操作失败") };
  }

  function optionalWindow(args: Record<string, unknown>): { ok: true; target: OptionalWindow } | { ok: false; error: string } {
    const target: OptionalWindow = {};
    if (args.window !== undefined) {
      if (typeof args.window !== "string" || args.window.trim().length === 0) {
        return { ok: false, error: "window 必须是非空的窗口标题片段" };
      }
      target.window = args.window;
    }
    if (args.handle !== undefined) {
      const handle = Number(args.handle);
      if (!Number.isInteger(handle) || handle <= 0) return { ok: false, error: "handle 必须是正整数" };
      target.handle = handle;
    }
    return { ok: true, target };
  }

  function boundedInteger(input: { value: unknown; label: string; maximum: number }): { ok: true; value?: number } | { ok: false; error: string } {
    const { value, label, maximum } = input;
    if (value === undefined) return { ok: true };
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > maximum) {
      return { ok: false, error: `${label} 必须是 1-${maximum} 的整数` };
    }
    return { ok: true, value };
  }

  function formatElement(element: any): string {
    const bounds = element?.bounds ?? {};
    const flags: string[] = [];
    if (element?.isEnabled === false) flags.push("disabled");
    if (element?.focusable) flags.push("focusable");
    const automationId = typeof element?.automationId === "string" && element.automationId.length > 0 ? ` #${element.automationId}` : "";
    const name = typeof element?.name === "string" && element.name.length > 0 ? element.name : "(无名)";
    return `${element?.id ?? ""} | ${element?.controlType ?? ""} | ${name}${automationId} | ${bounds.x ?? "?"},${bounds.y ?? "?"},${bounds.width ?? "?"}x${bounds.height ?? "?"}${flags.length > 0 ? ` | ${flags.join(",")}` : ""}`;
  }

  function elementActionResult(input: { value: any; failure: string; uiaText: string; pointerText: string }): { ok: boolean; text: string } {
    const { value, failure, uiaText, pointerText } = input;
    if (!value?.ok) return { ok: false, text: String(value?.error ?? failure) };
    if (value.dispatched !== true) return { ok: false, text: "边车未确认已派发操作" };
    if (value.used === "uia") return { ok: true, text: `${uiaText}${value.pattern ? `（${value.pattern}）` : ""}。` };
    if (value.used === "pointer") return { ok: true, text: `${pointerText}。` };
    return { ok: false, text: `边车返回了未知的执行方式: ${String(value.used)}` };
  }

  const screenshot: ToolDefinition = {
    name: "computer_screenshot",
    description: "截取整个桌面或指定窗口，返回图片路径和尺寸。指定 window/handle 时只截该窗口。",
    parameters: {
      name: { type: "string", required: false, description: "文件名" },
      window: { type: "string", required: false, description: "窗口标题片段（只截该窗口）" },
      handle: { type: "number", required: false, description: "窗口句柄（只截该窗口）" },
    },
    async invoke(_context, args) {
      const target = optionalWindow(args);
      if (!target.ok) return { ok: false, text: `参数不合法：${target.error}` };
      const name = typeof args.name === "string" && args.name.length > 0 ? args.name.replace(/[^\w.-]/g, "_") : `desktop-${Date.now()}.png`;
      const path = join(options.screenshotDirectory, name.endsWith(".png") ? name : `${name}.png`);
      try {
        return resultOf(await call("screenshot", {
          path,
          ...(target.target.window !== undefined ? { window: target.target.window } : {}),
          ...(target.target.handle !== undefined ? { handle: target.target.handle } : {}),
        }));
      } catch (error) {
        return bridgeFailure(error);
      }
    },
  };

  const windows: ToolDefinition = {
    name: "computer_windows",
    description: "列出桌面窗口标题与句柄。",
    parameters: {},
    async invoke() {
      try {
        const value = await call("windows");
        if (!value.ok) return resultOf(value);
        return { ok: true, text: (value.windows ?? []).map((window: any) => `${window.handle} | ${window.title}`).join("\n") };
      } catch (error) {
        return bridgeFailure(error);
      }
    },
  };

  const activate: ToolDefinition = {
    name: "computer_activate",
    description: "按标题激活窗口（前台模式）。",
    parameters: { title: { type: "string", required: true, description: "窗口标题片段" } },
    async invoke(context, args) {
      const mode = modeOf(context);
      if (mode === "background") return backgroundRefusal("computer_activate");
      try {
        return resultOf(await call("activate", { title: String(args.title ?? ""), mode }));
      } catch (error) {
        return bridgeFailure(error);
      }
    },
  };

  const click: ToolDefinition = {
    name: "computer_click",
    description: "在屏幕坐标点击（前台模式，会移动真实鼠标）。可选 window：期望的前台窗口标题片段，不在前台时拒绝点击。",
    parameters: {
      x: { type: "number", required: true, description: "X 坐标" },
      y: { type: "number", required: true, description: "Y 坐标" },
      button: { type: "string", required: false, description: "left/right/middle" },
      clicks: { type: "number", required: false, description: "点击次数" },
      window: { type: "string", required: false, description: "期望的前台窗口标题片段" },
    },
    async invoke(context, args) {
      if (modeOf(context) === "background") return backgroundRefusal("computer_click");
      const x = Number(args.x);
      const y = Number(args.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, text: "参数不合法：x/y 必须是数字" };
      if (args.button !== undefined && args.button !== "left" && args.button !== "right" && args.button !== "middle") {
        return { ok: false, text: "参数不合法：button 只能是 left/right/middle" };
      }
      if (args.clicks !== undefined && (typeof args.clicks !== "number" || !Number.isInteger(args.clicks) || args.clicks < 1 || args.clicks > 3)) {
        return { ok: false, text: "参数不合法：clicks 必须是 1-3 的整数" };
      }
      if (args.window !== undefined && (typeof args.window !== "string" || args.window.trim().length === 0)) {
        return { ok: false, text: "参数不合法：window 必须是非空的窗口标题片段" };
      }
      try {
        return resultOf(await call("click", {
          x,
          y,
          mode: modeOf(context),
          ...(typeof args.button === "string" ? { button: args.button } : {}),
          ...(typeof args.clicks === "number" ? { clicks: args.clicks } : {}),
          ...(typeof args.window === "string" ? { expect_window: args.window } : {}),
        }));
      } catch (error) {
        return bridgeFailure(error);
      }
    },
  };

  const type: ToolDefinition = {
    name: "computer_type",
    description: "向当前焦点窗口输入文本（前台模式）。",
    parameters: { text: { type: "string", required: true, description: "文本" } },
    async invoke(context, args) {
      if (modeOf(context) === "background") return backgroundRefusal("computer_type");
      try {
        return resultOf(await call("type", { text: String(args.text ?? ""), mode: modeOf(context) }));
      } catch (error) {
        return bridgeFailure(error);
      }
    },
  };

  const key: ToolDefinition = {
    name: "computer_key",
    description: "按键或组合键（前台模式），例如 enter、ctrl+s。",
    parameters: { keys: { type: "string", required: true, description: "键名" } },
    async invoke(context, args) {
      if (modeOf(context) === "background") return backgroundRefusal("computer_key");
      try {
        return resultOf(await call("key", { keys: String(args.keys ?? ""), mode: modeOf(context) }));
      } catch (error) {
        return bridgeFailure(error);
      }
    },
  };

  const ax: ToolDefinition = {
    name: "computer_ax",
    description: "读取指定窗口的 UI Automation 树（扁平列表）。默认最多 800 个元素、深度 15；返回元素 id、名称、控件类型、automationId、bounds、是否可用/可聚焦。元素 id 只对最新一次读取有效。",
    parameters: {
      window: { type: "string", required: false, description: "窗口标题片段" },
      handle: { type: "number", required: false, description: "窗口句柄" },
      max_elements: { type: "number", required: false, description: `最多元素数（默认 800，上限 ${MAX_ELEMENTS_LIMIT}）` },
      max_depth: { type: "number", required: false, description: `最大深度（默认 15，上限 ${MAX_DEPTH_LIMIT}）` },
    },
    async invoke(_context, args) {
      const target = optionalWindow(args);
      if (!target.ok) return { ok: false, text: `参数不合法：${target.error}` };
      if (target.target.window === undefined && target.target.handle === undefined) {
        return { ok: false, text: "参数不合法：需要 window 或 handle" };
      }
      const maxElements = boundedInteger({ value: args.max_elements, label: "max_elements", maximum: MAX_ELEMENTS_LIMIT });
      if (!maxElements.ok) return { ok: false, text: `参数不合法：${maxElements.error}` };
      const maxDepth = boundedInteger({ value: args.max_depth, label: "max_depth", maximum: MAX_DEPTH_LIMIT });
      if (!maxDepth.ok) return { ok: false, text: `参数不合法：${maxDepth.error}` };
      try {
        const value = await call("ax", {
          ...(target.target.window !== undefined ? { window: target.target.window } : {}),
          ...(target.target.handle !== undefined ? { handle: target.target.handle } : {}),
          ...(maxElements.value !== undefined ? { maxElements: maxElements.value } : {}),
          ...(maxDepth.value !== undefined ? { maxDepth: maxDepth.value } : {}),
        });
        if (!value?.ok) return resultOf(value);
        const elements = Array.isArray(value.elements) ? value.elements : [];
        const unreadable = typeof value.unreadable === "number" && value.unreadable > 0 ? `，${value.unreadable} 个节点读取失败` : "";
        const header = `窗口：${value.title ?? ""}（handle ${value.handle ?? ""}），快照 #${value.snapshot ?? ""}，共 ${value.count ?? elements.length} 个元素${value.truncated ? "（已截断，可缩小窗口或提高 max_elements/max_depth）" : ""}${unreadable}`;
        return { ok: true, text: elements.length > 0 ? `${header}\n${elements.map(formatElement).join("\n")}` : header };
      } catch (error) {
        return bridgeFailure(error);
      }
    },
  };

  const clickElement: ToolDefinition = {
    name: "computer_click_element",
    description: "按最新 computer_ax 的元素 id 点击或调用元素。先校验元素仍存在且名称/类型/边界未变；优先 UI Automation Invoke/SelectionItem（无需前台），否则在前台模式下要求目标窗口在前台并点击元素中心；后台模式不允许指针回退。",
    parameters: {
      id: { type: "string", required: true, description: "computer_ax 返回的元素 id" },
      button: { type: "string", required: false, description: "指针回退时的鼠标键 left/right/middle" },
      clicks: { type: "number", required: false, description: "指针回退时的点击次数（1-3）" },
    },
    async invoke(context, args) {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (id.length === 0) return { ok: false, text: "参数不合法：id 不能为空" };
      if (args.button !== undefined && args.button !== "left" && args.button !== "right" && args.button !== "middle") {
        return { ok: false, text: "参数不合法：button 只能是 left/right/middle" };
      }
      if (args.clicks !== undefined && (typeof args.clicks !== "number" || !Number.isInteger(args.clicks) || args.clicks < 1 || args.clicks > 3)) {
        return { ok: false, text: "参数不合法：clicks 必须是 1-3 的整数" };
      }
      try {
        const value = await call("click_element", {
          id,
          mode: modeOf(context),
          ...(typeof args.button === "string" ? { button: args.button } : {}),
          ...(typeof args.clicks === "number" ? { clicks: args.clicks } : {}),
        });
        return elementActionResult({
          value,
          failure: "点击元素失败",
          uiaText: "已用 UI Automation 后台点击元素",
          pointerText: "已用指针点击元素中心",
        });
      } catch (error) {
        return bridgeFailure(error);
      }
    },
  };

  const typeElement: ToolDefinition = {
    name: "computer_type_element",
    description: "按最新 computer_ax 的元素 id 设置文本。先校验元素仍存在且名称/类型/边界未变；优先 UI Automation ValuePattern（后台），否则在前台模式下要求目标窗口在前台、聚焦元素后用键盘输入；后台模式不允许键盘回退。",
    parameters: {
      id: { type: "string", required: true, description: "computer_ax 返回的元素 id" },
      text: { type: "string", required: true, description: "要设置的文本" },
    },
    async invoke(context, args) {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (id.length === 0) return { ok: false, text: "参数不合法：id 不能为空" };
      if (typeof args.text !== "string") return { ok: false, text: "参数不合法：text 必须是字符串" };
      try {
        const value = await call("type_element", { id, text: args.text, mode: modeOf(context) });
        return elementActionResult({
          value,
          failure: "设置元素文本失败",
          uiaText: "已用 UI Automation 设置文本",
          pointerText: "已聚焦元素并用键盘输入文本",
        });
      } catch (error) {
        return bridgeFailure(error);
      }
    },
  };

  return [screenshot, windows, activate, click, type, key, ax, clickElement, typeElement];
}
