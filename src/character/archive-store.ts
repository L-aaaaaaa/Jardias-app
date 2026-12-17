/**
 * 角色归档：只记录"哪些角色被归档"，不移动目录。
 *
 * 默认列表隐藏归档角色；需要时带 include=archived 查看。
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";

export interface ArchiveStore {
  list(): string[];
  isArchived(name: string): boolean;
  setArchived(name: string, archived: boolean): string[];
  path(): string;
}

export function createArchiveStore(filePath: string): ArchiveStore {
  function read(): string[] {
    if (!existsSync(filePath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
    } catch {
      return [];
    }
  }

  function write(names: string[]): void {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileAtomically(filePath, `${JSON.stringify([...new Set(names)], null, 2)}\n`);
  }

  return {
    list: read,
    isArchived(name) {
      return read().includes(name);
    },
    setArchived(name, archived) {
      const next = read().filter((item) => item !== name);
      if (archived) next.push(name);
      write(next);
      return next;
    },
    path: () => filePath,
  };
}
