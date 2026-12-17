/**
 * 只读文件工具：列目录与读文件。
 *
 * 写文件与执行命令暂不提供——它们必须先有审批与回滚设计，否则角色一次误操作
 * 就能把工作区弄坏。这条不是省事，是顺序问题：先能看清，再能改。
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { ToolDefinition } from "./registry.ts";
import { resolveInsideRoot, rootPath } from "./workspace.ts";
import type { RootDirectory } from "./workspace.ts";

const MAX_READ_BYTES = 200_000;

export interface FileToolOptions {
  rootDirectory: RootDirectory;
  /** 额外允许访问的绝对目录（偏好里的白名单），按角色取。 */
  allowedPaths?: (characterName: string) => string[];
}

export function createFileTools(options: FileToolOptions): ToolDefinition[] {
  const allowedFor = (characterName: string): string[] => options.allowedPaths?.(characterName) ?? [];
  /** 白名单路径用绝对路径展示，免得出现一串 ../。 */
  const labelFor = (absolutePath: string): string => {
    const rel = relative(rootPath(options.rootDirectory), absolutePath);
    return rel.startsWith("..") ? absolutePath : rel.split("\\").join("/");
  };
  const readFile: ToolDefinition = {
    concurrencySafe: true,
    name: "read_file",
    description: "读取一个文本文件的内容（超过 200KB 会被截断）。路径是工作区相对路径，或白名单目录的绝对路径。",
    parameters: {
      path: { type: "string", required: true, description: "相对工作区的路径" },
    },
    async invoke(context, args) {
      const target = resolveInsideRoot(rootPath(options.rootDirectory), String(args.path), allowedFor(context.characterName));
      const stats = statSync(target);
      if (stats.isDirectory()) return { ok: false, text: "这是一个目录，请用 get_directory_tree。" };
      const buffer = readFileSync(target);
      if (buffer.includes(0)) return { ok: false, text: "看起来是二进制文件，已跳过。" };
      const truncated = buffer.length > MAX_READ_BYTES;
      const text = buffer.subarray(0, MAX_READ_BYTES).toString("utf8");
      const header = `文件：${labelFor(target)}（${stats.size} 字节${truncated ? "，已截断" : ""}）`;
      return { ok: true, text: `${header}\n\n${text}` };
    },
  };

  const directoryTree: ToolDefinition = {
    concurrencySafe: true,
    name: "get_directory_tree",
    description: "列出目录树，可控制深度与条目上限；depth=0 只看当前层。路径是工作区相对路径，或白名单目录的绝对路径。",
    parameters: {
      path: { type: "string", description: "相对工作区的目录，默认 `.`" },
      depth: { type: "number", description: "展开层数，默认 2；0 表示只列当前层" },
      max_entries: { type: "number", description: "最多返回多少条，默认 200；超出会截断并提示" },
    },
    async invoke(context, args) {
      const target = resolveInsideRoot(rootPath(options.rootDirectory), typeof args.path === "string" ? args.path : ".", allowedFor(context.characterName));
      if (!existsSync(target)) return { ok: false, text: `目录不存在：${String(args.path ?? ".")}` };
      const depth = typeof args.depth === "number" && Number.isFinite(args.depth) ? Math.max(0, Math.floor(args.depth)) : 2;
      const maxEntries = typeof args.max_entries === "number" && Number.isFinite(args.max_entries) ? Math.max(1, Math.floor(args.max_entries)) : 200;
      const lines: string[] = [];
      let truncated = false;
      const walk = (directory: string, level: number, prefix: string): void => {
        if (truncated) return;
        const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) => {
          if (left.isDirectory() !== right.isDirectory()) return left.isDirectory() ? -1 : 1;
          return left.name.localeCompare(right.name);
        });
        for (const entry of entries) {
          if (lines.length >= maxEntries) {
            truncated = true;
            return;
          }
          const fullPath = join(directory, entry.name);
          const size = entry.isDirectory() ? 0 : statSync(fullPath).size;
          lines.push(`${prefix}${entry.isDirectory() ? "[目录]" : "[文件]"} ${entry.name}${entry.isDirectory() ? "" : ` (${size} 字节)`}`);
          if (entry.isDirectory() && level < depth) walk(fullPath, level + 1, `${prefix}  `);
        }
      };
      walk(target, 1, "");
      if (lines.length === 0) return { ok: true, text: "目录为空。" };
      const footer = truncated ? `\n（已截断：只显示前 ${maxEntries} 条，缩小范围再看）` : "";
      return { ok: true, text: `${lines.join("\n")}${footer}` };
    },
  };

  const searchInPath: ToolDefinition = {
    concurrencySafe: true,
    name: "search_in_path",
    description: "按 glob 模式匹配文件名（支持 `*` 与 `?`，例如 `*.md`、`note-?.txt`）。",
    parameters: {
      pattern: { type: "string", required: true, description: "glob 模式，如 `*.md`" },
      path: { type: "string", description: "起始目录，默认工作区根" },
    },
    async invoke(context, args) {
      const pattern = String(args.pattern ?? "");
      if (pattern.length === 0) return { ok: false, text: "pattern 不能为空。" };
      const target = resolveInsideRoot(rootPath(options.rootDirectory), typeof args.path === "string" ? args.path : ".", allowedFor(context.characterName));
      if (!existsSync(target)) return { ok: false, text: `目录不存在：${String(args.path ?? ".")}` };
      const regex = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
      const matches: string[] = [];
      const walk = (directory: string): void => {
        if (matches.length >= 200) return;
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
          const fullPath = join(directory, entry.name);
          if (regex.test(entry.name)) matches.push(labelFor(fullPath));
          if (entry.isDirectory()) walk(fullPath);
        }
      };
      walk(target);
      if (matches.length === 0) return { ok: true, text: `没有匹配 ${pattern} 的文件。` };
      return { ok: true, text: matches.join("\n") };
    },
  };

  const searchInContent: ToolDefinition = {
    concurrencySafe: true,
    name: "search_in_content",
    description: "在工作区文件内容里按正则搜索，返回文件、行号与该行内容。",
    parameters: {
      pattern: { type: "string", required: true, description: "正则表达式" },
      path: { type: "string", description: "起始目录，默认工作区根" },
      case_insensitive: { type: "boolean", description: "是否忽略大小写，默认 false" },
      max_results: { type: "number", description: "最多返回多少行，默认 20" },
    },
    async invoke(context, args) {
      const source = String(args.pattern ?? "");
      if (source.length === 0) return { ok: false, text: "pattern 不能为空。" };
      let regex: RegExp;
      try {
        regex = new RegExp(source, args.case_insensitive === true ? "i" : "");
      } catch (error) {
        return { ok: false, text: `正则不合法：${error instanceof Error ? error.message : String(error)}` };
      }
      const target = resolveInsideRoot(rootPath(options.rootDirectory), typeof args.path === "string" ? args.path : ".", allowedFor(context.characterName));
      if (!existsSync(target)) return { ok: false, text: `目录不存在：${String(args.path ?? ".")}` };
      const maxResults = typeof args.max_results === "number" ? Math.max(1, Math.floor(args.max_results)) : 20;
      const hits: string[] = [];
      const files = statSync(target).isFile() ? [target] : [];
      const walk = (directory: string): void => {
        if (hits.length >= maxResults) return;
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
          const fullPath = join(directory, entry.name);
          if (entry.isDirectory()) {
            walk(fullPath);
            continue;
          }
          if (entry.name.endsWith(".png") || entry.name.endsWith(".jpg") || entry.name.endsWith(".zip")) continue;
          files.push(fullPath);
        }
      };
      if (files.length === 0) walk(target);
      for (const file of files) {
        if (hits.length >= maxResults) break;
        let text: string;
        try {
          text = readFileSync(file, "utf8");
        } catch {
          continue;
        }
        const lines = text.split(/\r?\n/);
        for (let index = 0; index < lines.length; index += 1) {
          if (hits.length >= maxResults) break;
          if (regex.test(lines[index])) {
            hits.push(`${labelFor(file)}:${index + 1}: ${lines[index].trim().slice(0, 200)}`);
          }
        }
      }
      if (hits.length === 0) return { ok: true, text: `没有匹配 ${source} 的内容。` };
      return { ok: true, text: hits.join("\n") };
    },
  };

  return [readFile, directoryTree, searchInPath, searchInContent];
}
