/**
 * 模型分工：主模型 / 摘要压缩 / 子代理三个槽。
 *
 * 默认「M4 想 + Flash 做」：槽位为空时回落到角色当前模型。
 * 纪律：同一轮不来回切模型（换模型/换 effort 都会让前缀缓存重算），
 * 切换只发生在阶段交接。
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";

export interface ModelSlot {
  provider: string;
  ipu: string;
}

export interface ModelRouting {
  /** 主对话模型；为空 = 角色当前模型。 */
  main?: ModelSlot;
  /** 摘要/压缩模型。 */
  summary?: ModelSlot;
  /** 子代理模型。 */
  subagent?: ModelSlot;
}

export interface ModelRoutingStore {
  read(): ModelRouting;
  update(patch: Partial<Record<keyof ModelRouting, ModelSlot | null>>): ModelRouting;
  slotFor(purpose: string, fallback: ModelSlot): ModelSlot;
  path(): string;
}

const DISTILL_PATTERN = /distill|archive|summary|summar|compress|topic|review/i;

function readSlot(value: unknown): ModelSlot | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.provider !== "string" || typeof record.ipu !== "string") return undefined;
  if (record.provider.trim().length === 0 || record.ipu.trim().length === 0) return undefined;
  return { provider: record.provider.trim(), ipu: record.ipu.trim() };
}

export function createModelRoutingStore(filePath: string): ModelRoutingStore {
  function read(): ModelRouting {
    if (!existsSync(filePath)) return {};
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      if (typeof parsed !== "object" || parsed === null) return {};
      const record = parsed as Record<string, unknown>;
      const routing: ModelRouting = {};
      const main = readSlot(record.main);
      const summary = readSlot(record.summary);
      const subagent = readSlot(record.subagent);
      if (main) routing.main = main;
      if (summary) routing.summary = summary;
      if (subagent) routing.subagent = subagent;
      return routing;
    } catch {
      return {};
    }
  }

  function write(routing: ModelRouting): void {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileAtomically(filePath, `${JSON.stringify(routing, null, 2)}\n`);
  }

  return {
    read,
    update(patch) {
      const current = read();
      const next: ModelRouting = { ...current };
      for (const key of ["main", "summary", "subagent"] as const) {
        if (!(key in patch)) continue;
        const value = patch[key];
        if (value === undefined || value === null) {
          delete next[key];
          continue;
        }
        const slot = readSlot(value);
        if (!slot) throw new Error(`${key} 必须是 { provider, ipu }`);
        next[key] = slot;
      }
      write(next);
      return next;
    },
    slotFor(purpose, fallback) {
      const routing = read();
      if (DISTILL_PATTERN.test(purpose)) return routing.summary ?? fallback;
      return routing.main ?? fallback;
    },
    path: () => filePath,
  };
}
