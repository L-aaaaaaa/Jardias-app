import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * 测试用角色目录：放在独立的临时角色根目录下，避免 runtime 根目录和
 * 其他测试的同名角色相互污染。
 */
export function tempCharacterDirectory(prefix: string): string {
  const characterRoot = mkdtempSync(join(tmpdir(), prefix));
  return mkdtempSync(join(characterRoot, "角色-"));
}
