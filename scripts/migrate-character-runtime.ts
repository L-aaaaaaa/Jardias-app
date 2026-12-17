/**
 * 手动迁移旧角色目录里的运行时文件到 runtime/<角色根目录名>/<角色>/。
 *
 * 服务启动时会自动调用同一个迁移函数；这个脚本用于先看结果，或在没有
 * 启动完整服务时处理一个角色根目录。CHARACTER_ROOT 可指定其他根目录。
 */

import { join } from "node:path";
import { migrateCharacterRuntimeData } from "../src/character/migrate-character-runtime.ts";

const characterRoot = process.env.CHARACTER_ROOT ?? join(process.cwd(), "character_data");
const results = migrateCharacterRuntimeData(characterRoot);
let hasConflict = false;
for (const result of results) {
  if (result.moved.length > 0) {
    console.log(`${result.character}: 已迁移 ${result.moved.length} 项`);
  }
  if (result.conflicts.length > 0) {
    hasConflict = true;
    console.log(`${result.character}: 冲突未迁移 ${result.conflicts.join("、")}`);
  }
}
if (hasConflict) process.exitCode = 1;
