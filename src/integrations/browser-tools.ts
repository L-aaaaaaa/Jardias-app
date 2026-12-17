/**
 * 浏览器自动化（可选依赖 playwright-core）。
 * 使用本机 Edge/Chrome，不随核心启动；没装依赖时明确报错。
 */

import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import type { RootDirectory } from "../tool/workspace.ts";
import type { ToolDefinition } from "../tool/registry.ts";
import { assertRealPathInside } from "../tool/path-guard.ts";

interface BrowserSession {
  browser: any;
  page: any;
}

export interface BrowserToolsOptions {
  screenshotDirectory: string;
  /** 上传文件只能来自这里或其白名单目录；不提供时按当前工作目录。 */
  workspaceDirectory?: RootDirectory;
  /** 额外允许的绝对目录（偏好里的白名单）。 */
  allowedPaths?: (characterName: string) => string[];
}

/** 自检/浏览器自动化绝不能点实时服务的重启；DSH 没有这个保护，Jardias 自己保留。 */
export function isRestartClickTarget(id: string | undefined, text: string): boolean {
  return id === "restart-button" || text.trim() === "重启";
}

function defaultExecutable(): string | undefined {
  const candidates = [
    process.env.BROWSER_EXECUTABLE,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  ].filter((value): value is string => Boolean(value));
  return candidates.find((path) => existsSync(path));
}

export function createBrowserTools(options: BrowserToolsOptions): ToolDefinition[] {
  let session: BrowserSession | null = null;
  const workspaceFor = (): RootDirectory => options.workspaceDirectory ?? process.cwd();

  async function ensure(): Promise<BrowserSession> {
    if (session) return session;
    let playwright: any;
    try {
      playwright = await import("playwright-core");
    } catch {
      throw new Error("浏览器自动化依赖未安装：playwright-core");
    }
    const executablePath = defaultExecutable();
    const browser = await playwright.chromium.launch({
      ...(executablePath ? { executablePath } : {}),
      headless: process.env.BROWSER_HEADLESS !== "0",
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    session = { browser, page };
    return session;
  }

  function viewportOf(args: Record<string, unknown>): { width: number; height: number } | null {
    const width = Math.round(Number(args.width));
    const height = Math.round(Number(args.height));
    if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
    if (width < 320 || width > 2560 || height < 320 || height > 2160) return null;
    return { width, height };
  }

  const open: ToolDefinition = {
    name: "browser_open",
    description: "打开网页或本地页面，返回标题、URL 和正文摘要。会自动启动本机 Edge/Chrome。",
    parameters: {
      url: { type: "string", required: true, description: "http(s) URL 或 file:// URL" },
      width: { type: "number", description: "视口宽度（可选，320–2560）" },
      height: { type: "number", description: "视口高度（可选，320–2160）" },
    },
    async invoke(_context, args) {
      const url = typeof args.url === "string" ? args.url : "";
      if (!/^https?:\/\/|^file:\/\//.test(url)) return { ok: false, text: "只支持 http(s)/file URL" };
      const current = await ensure();
      const viewport = viewportOf(args);
      if (viewport) await current.page.setViewportSize(viewport);
      await current.page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
      const title = await current.page.title();
      const text = (await current.page.locator("body").innerText().catch(() => "")).slice(0, 4000);
      return { ok: true, text: `${title}\n${current.page.url()}\n\n${text}` };
    },
  };

  const snapshot: ToolDefinition = {
    name: "browser_snapshot",
    description: "读取当前页面标题、URL、可见正文和可交互元素（含 id、name、aria-*、data-* 与状态）。",
    parameters: {},
    async invoke() {
      const current = await ensure();
      const title = await current.page.title();
      const text = (await current.page.locator("body").innerText().catch(() => "")).slice(0, 6000);
      const controls = await current.page.locator("a,button,input,textarea,select").evaluateAll((nodes: any[]) =>
        nodes.slice(0, 80).map((node) => {
          const element = node as any;
          const tag = String(element.tagName || "").toLowerCase();
          const parts: string[] = [tag];
          const id = element.getAttribute("id");
          if (id) parts.push(`#${id}`);
          for (const name of [
            "type", "name", "role",
            "aria-label", "aria-pressed", "aria-expanded", "aria-checked",
            "aria-selected", "aria-disabled", "aria-valuenow",
          ]) {
            const value = element.getAttribute(name);
            if (value !== null && value !== "") parts.push(`[${name}=${String(value).slice(0, 60)}]`);
          }
          for (const name of ["disabled", "checked", "readonly", "required"]) {
            if (element.hasAttribute(name)) parts.push(`[${name}]`);
          }
          const dataAttributes = Array.from(
            element.attributes as ArrayLike<{ name: string; value: string }>,
          )
            .filter((attribute) => attribute.name.startsWith("data-"))
            .slice(0, 4);
          for (const attribute of dataAttributes) {
            parts.push(`[${attribute.name}=${String(attribute.value).slice(0, 60)}]`);
          }
          if (tag === "input" || tag === "textarea" || tag === "select") {
            const type = String(element.getAttribute("type") || "").toLowerCase();
            if (type !== "password" && typeof element.value === "string" && element.value.length > 0) {
              parts.push(`[value="${String(element.value).slice(0, 60)}"]`);
            }
          }
          const label = String(element.textContent ?? "").trim().slice(0, 40);
          if (label.length > 0) parts.push(`"${label}"`);
          return parts.join(" ");
        }),
      );
      return { ok: true, text: `${title}\n${current.page.url()}\n\n${text}\n\n--- 可交互元素 ---\n${controls.join("\n")}` };
    },
  };

  const click: ToolDefinition = {
    name: "browser_click",
    description: "点击当前页面的 CSS 选择器。",
    parameters: { selector: { type: "string", required: true, description: "CSS 选择器" } },
    async invoke(_context, args) {
      const selector = typeof args.selector === "string" ? args.selector : "";
      if (selector.length === 0) return { ok: false, text: "selector 不能为空" };
      const current = await ensure();
      const target = current.page.locator(selector).first();
      // 自检/调试经常直接操作实时界面；重启按钮会让服务把正在跑的回合一起带走。
      const danger = await target.evaluate((node: {
        id?: string;
        textContent?: string | null;
        closest?: (selector: string) => { id?: string } | null;
      }) => {
        const restart = Boolean(node.id === "restart-button" || node.closest?.("#restart-button"));
        return { restart, text: String(node.textContent ?? "").trim() };
      }).catch(() => ({ restart: false, text: "" }));
      if (danger.restart || isRestartClickTarget(undefined, danger.text)) {
        return {
          ok: false,
          text: "拒绝通过浏览器自动化点击「重启」：自检不能操作实时服务，否则会中断正在执行的回合。请用 preview_page 只读截图。",
        };
      }
      await target.click({ timeout: 10000 });
      return { ok: true, text: `已点击 ${selector}` };
    },
  };

  const type: ToolDefinition = {
    name: "browser_type",
    description: "在 CSS 选择器对应的输入框输入文本。",
    parameters: {
      selector: { type: "string", required: true, description: "CSS 选择器" },
      text: { type: "string", required: true, description: "文本" },
      submit: { type: "boolean", required: false, description: "输入后是否回车" },
    },
    async invoke(_context, args) {
      const selector = typeof args.selector === "string" ? args.selector : "";
      const text = typeof args.text === "string" ? args.text : "";
      if (selector.length === 0) return { ok: false, text: "selector 不能为空" };
      const current = await ensure();
      const locator = current.page.locator(selector).first();
      await locator.fill(text, { timeout: 10000 });
      if (args.submit === true) await locator.press("Enter");
      return { ok: true, text: `已输入 ${selector}` };
    },
  };

  const press: ToolDefinition = {
    name: "browser_press",
    description: "按键，例如 Enter、Escape、ArrowDown。",
    parameters: { key: { type: "string", required: true, description: "键名" } },
    async invoke(_context, args) {
      const key = typeof args.key === "string" ? args.key : "";
      if (!key) return { ok: false, text: "key 不能为空" };
      const current = await ensure();
      await current.page.keyboard.press(key);
      return { ok: true, text: `已按键 ${key}` };
    },
  };

  const hover: ToolDefinition = {
    name: "browser_hover",
    description: "把鼠标移到 CSS 选择器对应的元素上，触发 hover 菜单或提示。",
    parameters: { selector: { type: "string", required: true, description: "CSS 选择器" } },
    async invoke(_context, args) {
      const selector = typeof args.selector === "string" ? args.selector : "";
      if (selector.length === 0) return { ok: false, text: "selector 不能为空" };
      const current = await ensure();
      await current.page.locator(selector).first().hover({ timeout: 10000 });
      return { ok: true, text: `已悬停 ${selector}` };
    },
  };

  const drag: ToolDefinition = {
    name: "browser_drag",
    description: "按住 from 选择器拖到 to 选择器或 toX/toY 坐标；用于滑块、排序、画布拖动。",
    parameters: {
      from: { type: "string", required: true, description: "起点 CSS 选择器" },
      to: { type: "string", description: "终点选择器（与 toX/toY 二选一）" },
      toX: { type: "number", description: "终点 x" },
      toY: { type: "number", description: "终点 y" },
      steps: { type: "number", description: "移动步数，默认 12" },
    },
    async invoke(_context, args) {
      const from = typeof args.from === "string" ? args.from : "";
      if (from.length === 0) return { ok: false, text: "from 不能为空" };
      const current = await ensure();
      const source = current.page.locator(from).first();
      const sourceBox = await source.boundingBox();
      if (!sourceBox) return { ok: false, text: `找不到起点：${from}` };
      const startX = sourceBox.x + sourceBox.width / 2;
      const startY = sourceBox.y + sourceBox.height / 2;
      let endX = Number(args.toX);
      let endY = Number(args.toY);
      const to = typeof args.to === "string" ? args.to : "";
      if (to.length > 0) {
        const target = current.page.locator(to).first();
        const targetBox = await target.boundingBox();
        if (!targetBox) return { ok: false, text: `找不到终点：${to}` };
        endX = targetBox.x + targetBox.width / 2;
        endY = targetBox.y + targetBox.height / 2;
      }
      if (!Number.isFinite(endX) || !Number.isFinite(endY)) {
        return { ok: false, text: "to 或 toX/toY 至少要给一个" };
      }
      const steps = Math.max(1, Math.min(60, Math.round(Number(args.steps ?? 12))));
      await current.page.mouse.move(startX, startY);
      await current.page.mouse.down();
      await current.page.mouse.move(endX, endY, { steps });
      await current.page.mouse.up();
      return { ok: true, text: `已拖动 ${from} → ${to.length > 0 ? to : `${endX},${endY}`}` };
    },
  };

  const scroll: ToolDefinition = {
    name: "browser_scroll",
    description: "滚动当前页面：给 selector 滚到元素可见；否则按 deltaY/deltaX 滚动。",
    parameters: {
      selector: { type: "string", description: "可选：滚动到该元素" },
      deltaY: { type: "number", description: "纵向滚动量，默认 600" },
      deltaX: { type: "number", description: "横向滚动量，默认 0" },
    },
    async invoke(_context, args) {
      const current = await ensure();
      const selector = typeof args.selector === "string" ? args.selector : "";
      if (selector.length > 0) {
        await current.page.locator(selector).first().scrollIntoViewIfNeeded({ timeout: 10000 });
        return { ok: true, text: `已滚动到 ${selector}` };
      }
      const deltaY = Number(args.deltaY ?? 600);
      const deltaX = Number(args.deltaX ?? 0);
      if (!Number.isFinite(deltaY) || !Number.isFinite(deltaX)) {
        return { ok: false, text: "deltaX/deltaY 必须是数字" };
      }
      await current.page.mouse.wheel(deltaX, deltaY);
      return { ok: true, text: `已滚动 deltaX=${deltaX} deltaY=${deltaY}` };
    },
  };

  const wait: ToolDefinition = {
    name: "browser_wait",
    description: "等待：给 selector 等元素可见；否则等 milliseconds。",
    parameters: {
      selector: { type: "string", description: "可选：等待该元素可见" },
      milliseconds: { type: "number", description: "等待毫秒数，默认 500" },
      timeout: { type: "number", description: "selector 超时毫秒，默认 10000" },
    },
    async invoke(_context, args) {
      const current = await ensure();
      const selector = typeof args.selector === "string" ? args.selector : "";
      if (selector.length > 0) {
        const timeout = Math.max(1000, Math.min(60000, Number(args.timeout ?? 10000)));
        await current.page.locator(selector).first().waitFor({ state: "visible", timeout });
        return { ok: true, text: `已等到 ${selector}` };
      }
      const milliseconds = Math.max(0, Math.min(60000, Number(args.milliseconds ?? 500)));
      await current.page.waitForTimeout(milliseconds);
      return { ok: true, text: `已等待 ${milliseconds}ms` };
    },
  };

  const screenshot: ToolDefinition = {
    name: "browser_screenshot",
    description: "截取当前页面并保存到工作区，返回路径。",
    parameters: {
      name: { type: "string", required: false, description: "文件名" },
      width: { type: "number", description: "截图前切换到的视口宽度（可选）" },
      height: { type: "number", description: "截图前切换到的视口高度（可选）" },
    },
    async invoke(_context, args) {
      const current = await ensure();
      const viewport = viewportOf(args);
      if (viewport) await current.page.setViewportSize(viewport);
      const name = typeof args.name === "string" && args.name.length > 0 ? args.name.replace(/[^\w.-]/g, "_") : `browser-${Date.now()}.png`;
      const path = join(options.screenshotDirectory, name.endsWith(".png") ? name : `${name}.png`);
      mkdirSync(options.screenshotDirectory, { recursive: true });
      await current.page.screenshot({ path, fullPage: true });
      return { ok: true, text: `截图已保存：${path}` };
    },
  };

  const close: ToolDefinition = {
    name: "browser_close",
    description: "关闭当前浏览器会话。",
    parameters: {},
    async invoke() {
      if (session) {
        await session.browser.close().catch(() => undefined);
        session = null;
      }
      return { ok: true, text: "浏览器已关闭" };
    },
  };

  const preview: ToolDefinition = {
    name: "preview_page",
    description: "按多个视口宽度截取网页，并把图片直接交给视觉模型。用于界面、布局、响应式核查；默认 1280/900/700 三档。",
    parameters: {
      url: { type: "string", required: true, description: "http(s):// 或 file:// 地址" },
      widths: { type: "array", description: "视口宽度列表，默认 [1280,900,700]；最多 4 个，320–2560" },
      fullPage: { type: "boolean", description: "是否截整页，默认 false" },
      waitMilliseconds: { type: "number", description: "页面加载后等待毫秒数，默认 1200，最多 5000" },
    },
    async invoke(_context, args) {
      const url = typeof args.url === "string" ? args.url : "";
      if (!/^https?:\/\/|^file:\/\//.test(url)) return { ok: false, text: "只支持 http(s)/file URL" };
      const requested = Array.isArray(args.widths)
        ? args.widths.map((value) => Math.round(Number(value))).filter((value) => Number.isFinite(value))
        : [];
      const widths = (requested.length > 0 ? requested : [1280, 900, 700])
        .filter((width) => width >= 320 && width <= 2560)
        .slice(0, 4);
      if (widths.length === 0) return { ok: false, text: "宽度必须在 320–2560 之间" };
      const waitMilliseconds = Math.min(5000, Math.max(0, Number(args.waitMilliseconds ?? 1200) || 1200));
      const fullPage = args.fullPage === true;
      const current = await ensure();
      const parts: Array<{ type: "image"; url: string; detail: "high" }> = [];
      const saved: string[] = [];
      const errors: string[] = [];
      for (const width of widths) {
        let page: any = null;
        try {
          page = await current.browser.newPage({ viewport: { width, height: 900 } });
          await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
          if (waitMilliseconds > 0) await page.waitForTimeout(waitMilliseconds);
          mkdirSync(options.screenshotDirectory, { recursive: true });
          const path = join(options.screenshotDirectory, `preview-${width}-${Date.now()}.png`);
          await page.screenshot({ path, fullPage });
          saved.push(path);
          parts.push({
            type: "image",
            url: `data:image/png;base64,${readFileSync(path).toString("base64")}`,
            detail: "high",
          });
        } catch (error) {
          errors.push(`${width}px: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
          if (page) await page.close().catch(() => undefined);
        }
      }
      if (parts.length === 0) return { ok: false, text: `截图失败：${errors.join("；")}` };
      const suffix = errors.length > 0 ? `；失败：${errors.join("；")}` : "";
      return {
        ok: true,
        text: `已截取 ${widths.join(" / ")} px：${saved.join("、")}${suffix}`,
        parts,
      };
    },
  };

  const select: ToolDefinition = {
    name: "browser_select",
    description: "在 <select> 上按 value 或 label 选中一个选项，返回实际选中的值。",
    parameters: {
      selector: { type: "string", required: true, description: "<select> 的 CSS 选择器" },
      value: { type: "string", description: "按 option 的 value 选中" },
      label: { type: "string", description: "按 option 的可见文本选中（与 value 二选一）" },
    },
    async invoke(_context, args) {
      const selector = typeof args.selector === "string" ? args.selector : "";
      if (selector.length === 0) return { ok: false, text: "selector 不能为空" };
      const value = typeof args.value === "string" ? args.value : "";
      const label = typeof args.label === "string" ? args.label : "";
      if (value.length === 0 && label.length === 0) {
        return { ok: false, text: "value 或 label 至少要给一个" };
      }
      const current = await ensure();
      const locator = current.page.locator(selector).first();
      const count = await locator.count();
      if (count === 0) return { ok: false, text: `找不到元素：${selector}` };
      const tag = await locator.evaluate((node: any) => String(node.tagName || "").toLowerCase());
      if (tag !== "select") return { ok: false, text: `${selector} 不是 <select>（实际是 <${tag}>）` };
      const option = value.length > 0 ? { value } : { label };
      let picked: string | string[] | null = null;
      try {
        picked = await locator.selectOption(option, { timeout: 10000 });
      } catch (error) {
        const available = await locator
          .evaluate((node: any) =>
            Array.from(node.options as ArrayLike<{ value: string; label: string }>)
              .slice(0, 20)
              .map((item) => `${item.value}=${item.label}`),
          )
          .catch(() => [] as string[]);
        const hint = available.length > 0 ? `；可选：${available.join(", ")}` : "";
        return {
          ok: false,
          text: `选中失败：${error instanceof Error ? error.message : String(error)}${hint}`,
        };
      }
      const text =
        typeof picked === "string"
          ? picked
          : Array.isArray(picked)
            ? picked.join(", ")
            : String(picked ?? (value || label));
      return { ok: true, text: `已选中 ${selector}：${text}` };
    },
  };

  const upload: ToolDefinition = {
    name: "browser_upload",
    description: "给 input[type=file] 设置文件（工作区相对或绝对路径，只允许工作区与白名单目录），返回文件名列表。",
    parameters: {
      selector: { type: "string", required: true, description: "input[type=file] 的 CSS 选择器" },
      paths: { type: "array", required: true, description: "文件路径数组（工作区相对或绝对）" },
    },
    async invoke(context, args) {
      const selector = typeof args.selector === "string" ? args.selector : "";
      if (selector.length === 0) return { ok: false, text: "selector 不能为空" };
      const raw = Array.isArray(args.paths) ? args.paths : [];
      if (raw.length === 0) return { ok: false, text: "paths 不能为空" };
      if (raw.length > 20) return { ok: false, text: "一次最多 20 个文件" };
      const allowed = options.allowedPaths?.(context.characterName) ?? [];
      const resolvedPaths: string[] = [];
      for (const entry of raw) {
        const relativePath = typeof entry === "string" ? entry.trim() : "";
        if (relativePath.length === 0) return { ok: false, text: "paths 里有空字符串" };
        try {
          // realpath 后判定：工作区里的 junction/symlink 指向区外时会被拦下（字面前缀判定拦不住）。
          const guarded = assertRealPathInside(workspaceFor(), relativePath, {
            allowedPaths: allowed,
            mustBeFile: true,
            maxBytes: 50 * 1024 * 1024,
          });
          resolvedPaths.push(guarded.realPath);
        } catch (error) {
          return { ok: false, text: error instanceof Error ? error.message : String(error) };
        }
      }
      const current = await ensure();
      const locator = current.page.locator(selector).first();
      if ((await locator.count()) === 0) return { ok: false, text: `找不到元素：${selector}` };
      const type = await locator.evaluate((node: any) => String(node.getAttribute("type") || "").toLowerCase());
      if (type !== "file") return { ok: false, text: `${selector} 不是 input[type=file]（实际 type=${type || "无"}）` };
      try {
        await locator.setInputFiles(resolvedPaths, { timeout: 15000 });
      } catch (error) {
        return { ok: false, text: `设置文件失败：${error instanceof Error ? error.message : String(error)}` };
      }
      const names = await locator
        .evaluate((node: any) => Array.from(node.files || []).map((file: any) => String(file.name)))
        .catch(() => resolvedPaths.map((item) => basename(item)));
      return { ok: true, text: `已选择 ${names.length} 个文件：${names.join(", ")}` };
    },
  };

  return [open, snapshot, click, type, press, hover, drag, scroll, wait, select, upload, screenshot, preview, close];
}
