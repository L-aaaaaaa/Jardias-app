/**
 * 改动集：记录本轮/最近的写入，供"本轮改动"卡展示与回滚。
 *
 * 回滚走写入工具留下的快照：有新文件没有快照，回滚就是删掉它。
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { writeFileAtomically } from "../common/atomic-write.ts";

export interface ChangeEntry {
  id: string;
  characterName: string;
  tool: string;
  path: string;
  at: string;
  /** 覆盖前快照的绝对路径；新文件没有。 */
  snapshotPath?: string;
}

export interface ChangeInput {
  characterName: string;
  tool: string;
  path: string;
  at: string;
  snapshotPath?: string;
}

export interface ChangeTracker {
  record(input: ChangeInput): ChangeEntry;
  list(characterName: string): ChangeEntry[];
  get(id: string): ChangeEntry | undefined;
  /** 回滚：有快照就复制回去，没有就删除文件。 */
  rollback(id: string, workspace: string): { ok: boolean; error?: string };
  path(): string;
}

const MAX_ENTRIES = 300;

export function createChangeTracker(filePath: string, now: () => string = () => new Date().toISOString()): ChangeTracker {
  let counter = 0;

  function readAll(): ChangeEntry[] {
    if (!existsSync(filePath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is ChangeEntry => {
        if (typeof item !== "object" || item === null) return false;
        const record = item as Record<string, unknown>;
        return typeof record.id === "string" && typeof record.characterName === "string" && typeof record.path === "string";
      });
    } catch {
      return [];
    }
  }

  function writeAll(items: ChangeEntry[]): void {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileAtomically(filePath, `${JSON.stringify(items.slice(-MAX_ENTRIES), null, 2)}\n`);
  }

  const entries = readAll();

  function resolvePath(workspace: string, relative: string): string {
    return join(workspace, ...relative.split("/"));
  }

  return {
    record(input) {
      counter += 1;
      const entry: ChangeEntry = {
        id: `change-${Date.now().toString(36)}-${counter}`,
        ...input,
      };
      entries.push(entry);
      writeAll(entries);
      return entry;
    },
    list(characterName) {
      return [...entries].filter((entry) => entry.characterName === characterName).reverse();
    },
    get(id) {
      return entries.find((entry) => entry.id === id);
    },
    rollback(id, workspace) {
      const entry = entries.find((item) => item.id === id);
      if (!entry) return { ok: false, error: "没有这条改动记录" };
      const target = resolvePath(workspace, entry.path);
      try {
        if (entry.snapshotPath && existsSync(entry.snapshotPath)) {
          mkdirSync(dirname(target), { recursive: true });
          copyFileSync(entry.snapshotPath, target);
        } else {
          rmSync(target, { force: true });
        }
        const index = entries.findIndex((item) => item.id === id);
        if (index !== -1) entries.splice(index, 1);
        writeAll(entries);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    path: () => filePath,
  };
}

export function defaultChangesPath(uiStateDirectory: string): string {
  return join(uiStateDirectory, "changes.json");
}

/** 给界面看：文件 diff（有 git 仓库时），截断到 20KB。 */
export function diffForFile(workspace: string, relativePath: string): string {
  if (!existsSync(join(workspace, ".git"))) return "";
  try {
    const output = spawnGitDiff(workspace, relativePath);
    return output.length > 20_000 ? `${output.slice(0, 20_000)}\n…（已截断）` : output;
  } catch {
    return "";
  }
}

function spawnGitDiff(workspace: string, relativePath: string): string {
  try {
    return execFileSync("git", ["-C", workspace, "diff", "--", relativePath], {
      encoding: "utf8",
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
    }).trim();
  } catch {
    return "";
  }
}
