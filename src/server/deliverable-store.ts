/**
 * 交付物：模型的 present 工具登记的文件/图片/资料库引用。
 *
 * 登记的是引用，不是副本；下载时再解析路径，文件被删就明确报错。
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";

export type DeliverableKind = "file" | "image" | "document" | "link";

export interface Deliverable {
  id: string;
  characterName: string;
  title: string;
  description?: string;
  kind: DeliverableKind;
  /** 工作区相对路径（与 libraryId 二选一）。 */
  path?: string;
  libraryId?: string;
  createdAt: string;
}

export interface DeliverableStore {
  add(input: Omit<Deliverable, "id" | "createdAt">, now: string): Deliverable;
  list(characterName?: string): Deliverable[];
  get(id: string): Deliverable | undefined;
  path(): string;
}

export function createDeliverableStore(filePath: string): DeliverableStore {
  let counter = 0;

  function readAll(): Deliverable[] {
    if (!existsSync(filePath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is Deliverable => {
        if (typeof item !== "object" || item === null) return false;
        const record = item as Record<string, unknown>;
        return typeof record.id === "string" && typeof record.title === "string" && typeof record.characterName === "string";
      });
    } catch {
      return [];
    }
  }

  function writeAll(items: Deliverable[]): void {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileAtomically(filePath, `${JSON.stringify(items.slice(-200), null, 2)}\n`);
  }

  const items = readAll();

  return {
    add(input, now) {
      counter += 1;
      const deliverable: Deliverable = {
        ...input,
        id: `deliverable-${Date.now().toString(36)}-${counter}`,
        createdAt: now,
      };
      items.push(deliverable);
      writeAll(items);
      return deliverable;
    },
    list(characterName) {
      return [...items]
        .filter((item) => (characterName ? item.characterName === characterName : true))
        .reverse();
    },
    get(id) {
      return items.find((item) => item.id === id);
    },
    path: () => filePath,
  };
}

export function defaultDeliverablesPath(uiStateDirectory: string): string {
  return join(uiStateDirectory, "deliverables.json");
}

export function kindOfDeliverable(name: string): DeliverableKind {
  const extension = name.includes(".") ? name.split(".").pop()?.toLowerCase() ?? "" : "";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(extension)) return "image";
  if (["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "md", "txt"].includes(extension)) return "document";
  return "file";
}
