/**
 * 插件管理窗口的能力状态：A 级 enabled/installed，B 级 enabled。
 * 这是状态层；具体工具/后端的启用效果由各能力接线读取。
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";

export interface CapabilityState {
  enabled: boolean;
  installed: boolean;
}

export interface CapabilityStore {
  read(): Record<string, CapabilityState>;
  get(id: string): CapabilityState;
  update(id: string, patch: Partial<CapabilityState>): CapabilityState;
}

interface Stored {
  version: 1;
  entries: Record<string, CapabilityState>;
}

export function createCapabilityStore(filePath: string): CapabilityStore {
  function load(): Stored {
    if (!existsSync(filePath)) return { version: 1, entries: {} };
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return { version: 1, entries: {} };
      }
      const record = parsed as Record<string, unknown>;
      const entries = record.entries;
      if (typeof entries !== "object" || entries === null || Array.isArray(entries)) {
        return { version: 1, entries: {} };
      }
      const clean: Record<string, CapabilityState> = {};
      for (const [id, value] of Object.entries(entries)) {
        if (typeof value !== "object" || value === null) continue;
        const entry = value as Record<string, unknown>;
        clean[id] = {
          enabled: entry.enabled !== false,
          installed: entry.installed !== false,
        };
      }
      return { version: 1, entries: clean };
    } catch {
      return { version: 1, entries: {} };
    }
  }

  function save(state: Stored): void {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileAtomically(filePath, `${JSON.stringify(state, null, 2)}\n`);
  }

  return {
    read: () => ({ ...load().entries }),
    get(id) {
      return load().entries[id] ?? { enabled: true, installed: true };
    },
    update(id, patch) {
      const state = load();
      const current = state.entries[id] ?? { enabled: true, installed: true };
      const next = {
        enabled: patch.enabled ?? current.enabled,
        installed: patch.installed ?? current.installed,
      };
      state.entries[id] = next;
      save(state);
      return next;
    },
  };
}
