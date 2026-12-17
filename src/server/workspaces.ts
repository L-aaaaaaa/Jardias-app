/**
 * 多工作区注册表：路径、别名、最近使用顺序。
 *
 * 工具按"当前工作区"解析根目录；切换只改指针，不动文件。
 * 默认工作区（WORKSPACE_ROOT）始终在表里，删不掉。
 */

import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";

export interface WorkspaceEntry {
  id: string;
  path: string;
  alias: string;
  lastUsedAt: string;
}

interface StoredWorkspaces {
  currentId: string;
  entries: WorkspaceEntry[];
}

export interface WorkspaceStore {
  list(): WorkspaceEntry[];
  current(): WorkspaceEntry;
  add(input: { path: string; alias?: string }, now: string): WorkspaceEntry;
  remove(id: string): boolean;
  setCurrent(id: string, now: string): WorkspaceEntry;
  path(): string;
}

const MAX_WORKSPACES = 20;
const DEFAULT_ID = "default";

export function createWorkspaceStore(filePath: string, defaultPath: string, now: string): WorkspaceStore {
  const defaultEntry: WorkspaceEntry = {
    id: DEFAULT_ID,
    path: resolve(defaultPath),
    alias: "默认工作区",
    lastUsedAt: now,
  };

  function read(): StoredWorkspaces {
    if (!existsSync(filePath)) return { currentId: DEFAULT_ID, entries: [defaultEntry] };
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      if (typeof parsed !== "object" || parsed === null) return { currentId: DEFAULT_ID, entries: [defaultEntry] };
      const record = parsed as Record<string, unknown>;
      const entries = Array.isArray(record.entries)
        ? record.entries.filter((item): item is WorkspaceEntry => {
            if (typeof item !== "object" || item === null) return false;
            const entry = item as Record<string, unknown>;
            return typeof entry.id === "string" && typeof entry.path === "string" && typeof entry.alias === "string";
          })
        : [];
      const currentId = typeof record.currentId === "string" ? record.currentId : DEFAULT_ID;
      const withDefault = entries.some((entry) => entry.id === DEFAULT_ID) ? entries : [defaultEntry, ...entries];
      return {
        currentId: withDefault.some((entry) => entry.id === currentId) ? currentId : DEFAULT_ID,
        entries: withDefault,
      };
    } catch {
      return { currentId: DEFAULT_ID, entries: [defaultEntry] };
    }
  }

  function write(state: StoredWorkspaces): void {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileAtomically(filePath, `${JSON.stringify(state, null, 2)}\n`);
  }

  function currentOf(state: StoredWorkspaces): WorkspaceEntry {
    return state.entries.find((entry) => entry.id === state.currentId) ?? defaultEntry;
  }

  return {
    list() {
      return [...read().entries].sort((left, right) => (left.lastUsedAt < right.lastUsedAt ? 1 : -1));
    },
    current() {
      return currentOf(read());
    },
    add(input, at) {
      const absolute = resolve(input.path);
      if (!isAbsolute(input.path)) throw new Error("工作区必须是绝对路径");
      if (!existsSync(absolute)) throw new Error(`工作区不存在：${absolute}`);
      if (!statSync(absolute).isDirectory()) throw new Error("工作区必须是目录");
      const state = read();
      const existing = state.entries.find((entry) => entry.path === absolute);
      if (existing) {
        if (typeof input.alias === "string" && input.alias.trim().length > 0) existing.alias = input.alias.trim();
        existing.lastUsedAt = at;
        write(state);
        return existing;
      }
      if (state.entries.length >= MAX_WORKSPACES) throw new Error(`工作区最多 ${MAX_WORKSPACES} 个`);
      const entry: WorkspaceEntry = {
        id: `ws-${Date.now().toString(36)}`,
        path: absolute,
        alias: input.alias?.trim() || absolute.split(/[\\/]/).pop() || absolute,
        lastUsedAt: at,
      };
      state.entries.push(entry);
      write(state);
      return entry;
    },
    remove(id) {
      if (id === DEFAULT_ID) return false;
      const state = read();
      const next = state.entries.filter((entry) => entry.id !== id);
      if (next.length === state.entries.length) return false;
      write({
        entries: next,
        currentId: state.currentId === id ? DEFAULT_ID : state.currentId,
      });
      return true;
    },
    setCurrent(id, at) {
      const state = read();
      const target = state.entries.find((entry) => entry.id === id);
      if (!target) throw new Error("没有这个工作区");
      target.lastUsedAt = at;
      write({ entries: state.entries, currentId: id });
      return target;
    },
    path: () => filePath,
  };
}
