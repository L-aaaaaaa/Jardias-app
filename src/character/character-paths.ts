/**
 * 角色数据的路径边界。
 *
 * `character_data/<角色>/` 只放可迁移的角色数据：
 * config.json、history.json、experience.md、summaries/、tasks.json。
 *
 * 宿主级的运行时、用量、缓存、调试快照统一放在角色根目录的兄弟
 * `runtime/<角色根目录名>/<角色>/` 下；它们不属于角色本体，复制一个角色目录
 * 时不会带走。用角色根目录名做命名空间，避免不同角色根目录的同名角色串数据。
 */

import { basename, dirname, join, resolve } from "node:path";

/** 角色本体的文件名；这些文件是迁移角色时要携带的数据。 */
export const CHARACTER_DATA_FILES = {
  config: "config.json",
  history: "history.json",
  experience: "experience.md",
  summaries: "summaries",
  topics: "topics",
  tasks: "tasks.json",
} as const;

/** 宿主状态的文件名；这些文件不进角色目录。 */
export const CHARACTER_RUNTIME_FILES = {
  runtime: "runtime.json",
  state: "state.json",
  usage: "usage.json",
  calls: "calls.jsonl",
  inbox: "inbox.json",
  msg1Prefix: "cache/msg1-prefix.json",
  attributionOverrides: "cache-attribution-overrides.json",
  contextSnapshots: "context-snapshots",
  backups: "backups",
} as const;

/** 角色数据根目录的兄弟 runtime 根目录（按角色根目录名隔离）。 */
export function characterRuntimeRootOfCharacterRoot(characterRoot: string): string {
  const absolute = resolve(characterRoot);
  return join(dirname(absolute), "runtime", basename(absolute));
}

/** 某个角色目录对应的宿主 runtime 目录。 */
export function characterRuntimeDirectoryOf(characterDirectory: string): string {
  const absolute = resolve(characterDirectory);
  const characterName = basename(absolute);
  const characterRoot = dirname(absolute);
  return join(characterRuntimeRootOfCharacterRoot(characterRoot), characterName);
}

/** 某个角色目录对应的宿主 runtime 文件。 */
export function characterRuntimePathOf(characterDirectory: string, relativePath: string): string {
  return join(characterRuntimeDirectoryOf(characterDirectory), relativePath);
}
