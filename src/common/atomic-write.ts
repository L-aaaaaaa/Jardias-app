/**
 * 原子写：先写临时文件再 rename。
 *
 * Windows 上 rename 偶尔会撞上文件被占用（杀毒/索引器），所以带短重试——
 * 这不是掩盖错误，是承认文件系统不是原子的。
 */

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const MAX_ATTEMPTS = 6;

function sleepSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function renameWithRetry(from: string, to: string): void {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      lastError = error;
      if (attempt === MAX_ATTEMPTS) break;
      sleepSync(5 * attempt);
    }
  }
  throw lastError;
}

export function writeFileAtomically(filePath: string, content: string | Buffer): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp`;
  writeFileSync(temporaryPath, content);
  renameWithRetry(temporaryPath, filePath);
}
