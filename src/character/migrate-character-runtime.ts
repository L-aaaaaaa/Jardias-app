/**
 * 一次性迁移：旧版本把运行时文件写在角色目录内。
 *
 * 迁移只移动非角色语义的数据到 runtime/<角色>/：
 * runtime.json、state.json、usage.json、calls.jsonl、缓存、调试快照和历史备份。
 * history.json / config.json / experience.md / summaries / tasks.json 留在原处。
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  CHARACTER_RUNTIME_FILES,
  characterRuntimeDirectoryOf,
} from "./character-paths.ts";

export interface CharacterRuntimeMigration {
  character: string;
  moved: string[];
  conflicts: string[];
}

function sameFile(left: string, right: string): boolean {
  try {
    if (statSync(left).size !== statSync(right).size) return false;
    return readFileSync(left).equals(readFileSync(right));
  } catch {
    return false;
  }
}

function moveFile(source: string, target: string, label: string, result: CharacterRuntimeMigration): void {
  if (!existsSync(source)) return;
  mkdirSync(dirname(target), { recursive: true });
  if (existsSync(target)) {
    if (sameFile(source, target)) {
      unlinkSync(source);
      result.moved.push(`${label} (deduped)`);
      return;
    }
    result.conflicts.push(label);
    return;
  }
  try {
    renameSync(source, target);
  } catch {
    // 跨盘或目标被占用时退化为复制；先写目标再删源，避免半途丢数据。
    copyFileSync(source, target);
    unlinkSync(source);
  }
  result.moved.push(label);
}

function moveDirectory(source: string, target: string, label: string, result: CharacterRuntimeMigration): void {
  if (!existsSync(source)) return;
  if (!existsSync(target)) {
    mkdirSync(dirname(target), { recursive: true });
    try {
      renameSync(source, target);
    } catch {
      mkdirSync(target, { recursive: true });
      for (const entry of readdirSync(source, { withFileTypes: true })) {
        if (entry.isDirectory()) moveDirectory(join(source, entry.name), join(target, entry.name), label, result);
        else moveFile(join(source, entry.name), join(target, entry.name), label, result);
      }
      rmSync(source, { recursive: true, force: true });
    }
    result.moved.push(label);
    return;
  }
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const childSource = join(source, entry.name);
    const childTarget = join(target, entry.name);
    if (entry.isDirectory()) moveDirectory(childSource, childTarget, label, result);
    else moveFile(childSource, childTarget, label, result);
  }
  if (readdirSync(source).length === 0) rmSync(source, { recursive: true, force: true });
}

function removeIfEmpty(directory: string): void {
  if (existsSync(directory) && readdirSync(directory).length === 0) {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** 迁移一个角色的旧运行时文件；幂等且先写后删。 */
export function migrateCharacterRuntime(characterDirectory: string): CharacterRuntimeMigration {
  const character = basename(characterDirectory);
  const runtimeDirectory = characterRuntimeDirectoryOf(characterDirectory);
  const result: CharacterRuntimeMigration = { character, moved: [], conflicts: [] };
  const move = (relative: string, targetRelative = relative): void =>
    moveFile(join(characterDirectory, relative), join(runtimeDirectory, targetRelative), relative, result);

  move(CHARACTER_RUNTIME_FILES.runtime);
  move(CHARACTER_RUNTIME_FILES.state);
  move(CHARACTER_RUNTIME_FILES.usage);
  move(CHARACTER_RUNTIME_FILES.calls);
  move(CHARACTER_RUNTIME_FILES.attributionOverrides);
  move("context/msg1-prefix.json", CHARACTER_RUNTIME_FILES.msg1Prefix);
  moveDirectory(
    join(characterDirectory, CHARACTER_RUNTIME_FILES.contextSnapshots),
    join(runtimeDirectory, CHARACTER_RUNTIME_FILES.contextSnapshots),
    CHARACTER_RUNTIME_FILES.contextSnapshots,
    result,
  );

  // history.json.bak-* 是恢复用备份，不是可迁移的角色本体。
  for (const entry of readdirSync(characterDirectory, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.startsWith("history.json.bak-")) continue;
    moveFile(
      join(characterDirectory, entry.name),
      join(runtimeDirectory, CHARACTER_RUNTIME_FILES.backups, entry.name),
      entry.name,
      result,
    );
  }
  removeIfEmpty(join(characterDirectory, "context"));
  return result;
}

/** 迁移角色根目录下的全部角色。 */
export function migrateCharacterRuntimeData(characterRoot: string): CharacterRuntimeMigration[] {
  if (!existsSync(characterRoot)) return [];
  const results: CharacterRuntimeMigration[] = [];
  for (const entry of readdirSync(characterRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    results.push(migrateCharacterRuntime(join(characterRoot, entry.name)));
  }
  return results;
}
