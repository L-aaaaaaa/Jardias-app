/**
 * experience.md 存储：整份文档一次写入，原子替换。
 * 读回来的是渲染产物；任何时刻都可以从权威重算，因此渲染失败只需再渲染一次。
 */

import { existsSync, readFileSync } from "node:fs";
import { writeFileAtomically } from "../common/atomic-write.ts";

export interface ExperienceStore {
  read(): string | null;
  write(markdown: string): void;
}

export function createExperienceStore(filePath: string): ExperienceStore {
  return {
    read() {
      if (!existsSync(filePath)) return null;
      return readFileSync(filePath, "utf8");
    },
    write(markdown) {
      writeFileAtomically(filePath, markdown);
    },
  };
}
