/**
 * 开发辅助工具：跨轮任务清单、风格检查、符号与依赖查询。
 *
 * 这几样是"角色自己改代码"时最容易缺的：知道上一轮做到哪、改之前先看影响面、
 * 提交前能自己发现风格问题。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Clock } from "../common/clock.ts";
import { writeFileAtomically } from "../common/atomic-write.ts";
import type { ToolDefinition } from "./registry.ts";
import { resolveInsideRoot } from "./workspace.ts";
import type { RootDirectory } from "./workspace.ts";
import { CHARACTER_DATA_FILES } from "../character/character-paths.ts";

export interface DevToolDeps {
  /** 工作区根目录（读代码、跑风格检查）。 */
  rootDirectory: RootDirectory;
  /** 角色数据根目录（任务清单写在这里，跨轮持久化）。 */
  characterRoot: string;
  clock: Clock;
  /** 额外允许访问的绝对目录（偏好里的白名单），按角色取。 */
  allowedPaths?: (characterName: string) => string[];
}

interface TaskItem {
  id: string;
  title: string;
  status: "todo" | "doing" | "done" | "blocked";
  note?: string;
  createdAt: string;
  updatedAt: string;
}

function tasksPathOf(characterRoot: string, name: string): string {
  return join(characterRoot, name, CHARACTER_DATA_FILES.tasks);
}

function readTasks(characterRoot: string, name: string): TaskItem[] {
  const path = tasksPathOf(characterRoot, name);
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as TaskItem[]) : [];
  } catch {
    return [];
  }
}

function writeTasks(characterRoot: string, name: string, tasks: TaskItem[]): void {
  const path = tasksPathOf(characterRoot, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomically(path, `${JSON.stringify(tasks, null, 2)}\n`);
}

export function createDevTools(deps: DevToolDeps): ToolDefinition[] {
  const allowedFor = (characterName: string): string[] => deps.allowedPaths?.(characterName) ?? [];
  const task: ToolDefinition = {
    name: "goal",
    description: [
      "跨轮目标清单（落盘，下一轮还在），用 action 区分动作：",
      "- add：记一件要做的事（title 必填，note 可选）；",
      "- list：按状态与创建顺序列出；",
      "- update：改状态或备注（id + status 必填，status 只能是 todo / doing / done / blocked）。",
    ].join("\n"),
    parameters: {
      action: { type: "string", required: true, description: "add / list / update" },
      title: { type: "string", description: "add 用：任务标题" },
      note: { type: "string", description: "add / update 用：备注或断点" },
      id: { type: "string", description: "update 用：任务 id" },
      status: { type: "string", description: "update 用：todo / doing / done / blocked" },
    },
    async invoke(context, args) {
      const action = String(args.action ?? "").trim();
      if (action === "add") {
        const title = String(args.title ?? "").trim();
        if (title.length === 0) return { ok: false, text: "[ERR] action=add 需要 title。" };
        const tasks = readTasks(deps.characterRoot, context.characterName);
        const now = deps.clock.now();
        const id = `task-${tasks.length + 1}`;
        const note = typeof args.note === "string" ? args.note : undefined;
        tasks.push({ id, title, status: "todo", ...(note ? { note } : {}), createdAt: now, updatedAt: now });
        writeTasks(deps.characterRoot, context.characterName, tasks);
        return { ok: true, text: `[OK] 已加入任务 ${id}：${title}` };
      }
      if (action === "list") {
        const tasks = readTasks(deps.characterRoot, context.characterName);
        if (tasks.length === 0) return { ok: true, text: "任务清单为空。" };
        const lines = tasks.map((item) => `${item.id} [${item.status}] ${item.title}${item.note ? ` —— ${item.note}` : ""}`);
        return { ok: true, text: lines.join("\n") };
      }
      if (action === "update") {
        const id = String(args.id ?? "");
        const status = String(args.status ?? "");
        if (!["todo", "doing", "done", "blocked"].includes(status)) {
          return { ok: false, text: "[ERR] status 只能是 todo/doing/done/blocked。" };
        }
        const tasks = readTasks(deps.characterRoot, context.characterName);
        const item = tasks.find((entry) => entry.id === id);
        if (!item) return { ok: false, text: `[ERR] 没有这个任务：${id}` };
        item.status = status as TaskItem["status"];
        if (typeof args.note === "string") item.note = args.note;
        item.updatedAt = deps.clock.now();
        writeTasks(deps.characterRoot, context.characterName, tasks);
        return { ok: true, text: `[OK] ${id} → ${status}` };
      }
      return { ok: false, text: `action 只能是 add / list / update，收到 ${action || "空"}。` };
    },
  };

  const styleCheck: ToolDefinition = {
    name: "style_check",
    description: [
      "按工程风格规范做基础检查：Tab、行尾空白、CRLF、超长行（>120）、文件末尾缺换行。",
      "",
      "只报告问题，不改文件；参数 paths 可限定几个目录或文件（默认 src）。",
    ].join("\n"),
    parameters: {
      paths: { type: "array", description: '相对工作区的路径列表，如 ["src","tests"]' },
    },
    concurrencySafe: true,
    async invoke(context, args) {
      const requested = Array.isArray(args.paths) ? args.paths.filter((item): item is string => typeof item === "string") : ["src"];
      const issues: string[] = [];
      const extensions = /\.(ts|tsx|js|jsx|mjs|cjs|css|html|md)$/;
      const walk = (path: string) => {
        const absolute = resolveInsideRoot(deps.rootDirectory, path, allowedFor(context.characterName));
        if (!existsSync(absolute)) return;
        if (statSync(absolute).isDirectory()) {
          for (const entry of readdirSync(absolute, { withFileTypes: true })) {
            if (["node_modules", ".git", "character_data", ".snapshots"].includes(entry.name)) continue;
            walk(`${path}/${entry.name}`);
          }
          return;
        }
        if (!extensions.test(absolute)) return;
        const text = readFileSync(absolute, "utf8");
        const lines = text.split("\n");
        lines.forEach((line, index) => {
          if (line.includes("\t")) issues.push(`${path}:${index + 1} 含 Tab`);
          if (/[ \t]+$/.test(line)) issues.push(`${path}:${index + 1} 行尾空白`);
          if (line.length > 120) issues.push(`${path}:${index + 1} 超过 120 列`);
        });
        if (text.includes("\r\n")) issues.push(`${path} 使用 CRLF 换行`);
        if (text.length > 0 && !text.endsWith("\n")) issues.push(`${path} 末尾缺少换行`);
      };
      for (const path of requested) walk(path);
      const unique = [...new Set(issues)];
      return {
        ok: unique.length === 0,
        text: unique.length === 0 ? "[OK] 风格检查通过。" : `发现 ${unique.length} 处问题：\n${unique.slice(0, 30).join("\n")}`,
      };
    },
  };

  const symbolSearch: ToolDefinition = {
    name: "symbol_search",
    description: "按符号名找定义与引用（function/class/const/interface/type + 普通引用）。",
    parameters: {
      name: { type: "string", required: true, description: "符号名" },
      path: { type: "string", description: "搜索起点，默认 src" },
    },
    concurrencySafe: true,
    async invoke(context, args) {
      const name = String(args.name ?? "");
      if (name.length === 0) return { ok: false, text: "[ERR] name 不能为空。" };
      const start = typeof args.path === "string" ? args.path : "src";
      const definition = new RegExp(`\\b(function|class|const|let|interface|type|enum)\\s+${name}\\b`);
      const hits: string[] = [];
      const walk = (path: string) => {
        const absolute = resolveInsideRoot(deps.rootDirectory, path, allowedFor(context.characterName));
        if (!existsSync(absolute)) return;
        if (statSync(absolute).isDirectory()) {
          for (const entry of readdirSync(absolute, { withFileTypes: true })) {
            if (["node_modules", ".git", "character_data", ".snapshots"].includes(entry.name)) continue;
            walk(`${path}/${entry.name}`);
          }
          return;
        }
        if (!/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(absolute)) return;
        readFileSync(absolute, "utf8").split(/\r?\n/).forEach((line, index) => {
          if (!new RegExp(`\\b${name}\\b`).test(line)) return;
          const marker = definition.test(line) ? "定义" : "引用";
          hits.push(`[${marker}] ${path}:${index + 1}: ${line.trim().slice(0, 160)}`);
        });
      };
      walk(start);
      return { ok: true, text: hits.length > 0 ? hits.slice(0, 60).join("\n") : "没有找到这个符号。" };
    },
  };
  const dependencyGraph: ToolDefinition = {
    name: "dependency_graph",
    description: [
      "看模块依赖图：列出某个文件直接 import 了谁、又被谁 import。",
      "",
      "只解析相对路径 import/export，不解析 node: 与包名；用于改代码前判断影响面。",
      "include_tests=true 时再列出提到这个模块的测试文件。",
    ].join("\n"),
    parameters: {
      module: { type: "string", required: true, description: "相对工作区的模块路径，如 src/server/host.ts" },
      include_tests: { type: "boolean", description: "是否同时列出提到它的测试文件，默认 false" },
    },
    concurrencySafe: true,
    async invoke(context, args) {
      const target = String(args.module ?? "").trim();
      if (target.length === 0) return { ok: false, text: "[ERR] module 不能为空。" };
      const normalized = target.replace(/\\/g, "/").replace(/^\.\//, "");
      const modules = new Map<string, string[]>();
      const walk = (path: string) => {
        const absolute = resolveInsideRoot(deps.rootDirectory, path, allowedFor(context.characterName));
        if (!existsSync(absolute)) return;
        if (statSync(absolute).isDirectory()) {
          for (const entry of readdirSync(absolute, { withFileTypes: true })) {
            if (["node_modules", ".git", "character_data", ".snapshots"].includes(entry.name)) continue;
            walk(`${path}/${entry.name}`);
          }
          return;
        }
        if (!/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(absolute)) return;
        const text = readFileSync(absolute, "utf8");
        const imports: string[] = [];
        for (const match of text.matchAll(/(?:import|export)[^;]*?from\s+["'](\.[^"']+)["']/g)) {
          const resolved = join(path.split("/").slice(0, -1).join("/"), match[1]).replace(/\\/g, "/");
          imports.push(resolved.replace(/\/\.\//g, "/"));
        }
        modules.set(path.replace(/^\.\//, ""), imports);
      };
      walk("src");
      const direct = modules.get(normalized) ?? [];
      const dependents = [...modules.entries()]
        .filter(([_, imports]) => imports.some((item) => item === normalized || item.replace(/\.(ts|tsx|js|jsx)$/, "") === normalized.replace(/\.(ts|tsx|js|jsx)$/, "")))
        .map(([file]) => file);
      // 测试文件不是 import 关系，只能按名字扫一遍；默认不扫，避免每次改代码都做全量读。
      const tests: string[] = [];
      if (args.include_tests === true) {
        const stem = normalized.split("/").pop()?.replace(/\.(ts|tsx|js|jsx|mjs|cjs)$/, "") ?? normalized;
        const scan = (path: string): void => {
          const absolute = resolveInsideRoot(deps.rootDirectory, path, allowedFor(context.characterName));
          if (!existsSync(absolute) || tests.length >= 20) return;
          if (statSync(absolute).isDirectory()) {
            for (const entry of readdirSync(absolute, { withFileTypes: true })) {
              if (["node_modules", ".git", "character_data", ".snapshots"].includes(entry.name)) continue;
              scan(`${path}/${entry.name}`);
            }
            return;
          }
          if (!/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(absolute)) return;
          if (readFileSync(absolute, "utf8").includes(stem)) tests.push(path);
        };
        scan("tests");
      }
      return {
        ok: true,
        text: [
          `模块: ${normalized}`,
          `依赖 (${direct.length}): ${direct.length > 0 ? direct.join(", ") : "无"}`,
          `被依赖 (${dependents.length}): ${dependents.length > 0 ? dependents.join(", ") : "无"}`,
          ...(args.include_tests === true
            ? [`测试提到 (${tests.length}): ${tests.length > 0 ? tests.join(", ") : "无"}`]
            : []),
        ].join("\n"),
      };
    },
  };
  return [task, styleCheck, symbolSearch, dependencyGraph];
}
