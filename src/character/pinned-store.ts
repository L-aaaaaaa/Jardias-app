/**
 * 置顶角色：只影响界面顺序，不改角色内容。
 *
 * 存在角色根目录的 pinned.json（字符串数组），随角色目录一起走。
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function pinnedPathOf(rootDirectory: string): string {
  return join(rootDirectory, "pinned.json");
}

export function readPinned(rootDirectory: string): string[] {
  const path = pinnedPathOf(rootDirectory);
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function writePinned(rootDirectory: string, names: string[]): string[] {
  const unique = [...new Set(names)];
  writeFileSync(pinnedPathOf(rootDirectory), `${JSON.stringify(unique, null, 2)}\n`, "utf8");
  return unique;
}
