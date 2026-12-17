/**
 * 层文件存储：一条摘要一个文件，目录按层级组织，对齐参考实现的
 * `summaries/L1/L1-20260719-111548.json` 布局。
 *
 * 只追加、不删除（不变量 4）。旧布局（每层一个数组文件 L1.json）仍能读，
 * 只是新写入一律走"一条一文件"。
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";
import type { PyramidKind, SummaryEntry } from "../data-shape/summary.ts";
import type { StoredSummary } from "./summary-serialization.ts";
import { fromStoredSummary, toStoredSummary } from "./summary-serialization.ts";

const LEGACY_DIRECTORY_BY_PYRAMID: Record<PyramidKind, string> = {
  history: "历史摘要",
  topic: "话题摘要",
  document: "文档摘要",
};

export interface LayerStore {
  read(level: number): SummaryEntry[];
  append(entry: SummaryEntry): void;
  /** 已经写过文件的层级：读摘要时只碰这些层，不必逐层探测。 */
  levels(): number[];
}

export interface LayerStoreOptions {
  /** 角色的 summaries 目录。 */
  directory: string;
  pyramid: PyramidKind;
  /** 话题金字塔必须给标签；其他金字塔不需要。 */
  topicLabel?: string;
}

function levelDirectory(directory: string, level: number): string {
  return join(directory, `L${level}`);
}

/** 文件名：优先用条目 id，没有就用金字塔+时间戳。 */
function fileNameOf(entry: SummaryEntry, level: number): string {
  const stamp = entry.summaryTime.replace(/[-: ]/g, "").slice(0, 15);
  const prefix = entry.pyramid === "topic" ? "T" : `L${level}`;
  const id = entry.id ?? `${prefix}-${stamp}`;
  return `${id}.json`;
}

export function createLayerStore(options: LayerStoreOptions): LayerStore {
  if (options.pyramid === "topic" && !options.topicLabel) throw new Error("话题金字塔必须提供话题标签");
  /** 解析缓存：文件没变就不重复 parse（长期档案每轮都要读摘要）。 */
  const cache = new Map<string, { signature: string; entry: SummaryEntry | null }>();

  function parseFile(filePath: string): SummaryEntry | null {
    const signature = existsSync(filePath) ? `${statSync(filePath).size}:${statSync(filePath).mtimeMs}` : "missing";
    const cached = cache.get(filePath);
    if (cached && cached.signature === signature) return cached.entry;
    if (signature === "missing") {
      cache.set(filePath, { signature, entry: null });
      return null;
    }
    let entry: SummaryEntry | null = null;
    try {
      const stored = JSON.parse(readFileSync(filePath, "utf8")) as StoredSummary;
      entry = fromStoredSummary(stored, options.pyramid);
    } catch {
      entry = null;
    }
    cache.set(filePath, { signature, entry });
    return entry;
  }

  /** 旧布局：每层一个数组文件。 */
  function readLegacy(level: number): SummaryEntry[] {
    const directory = join(options.directory, LEGACY_DIRECTORY_BY_PYRAMID[options.pyramid]);
    const segments = [directory];
    if (options.topicLabel) segments.push(options.topicLabel);
    const filePath = join(...segments, `L${level}.json`);
    if (!existsSync(filePath)) return [];
    const signature = `${statSync(filePath).size}:${statSync(filePath).mtimeMs}`;
    const cached = cache.get(filePath);
    if (cached && cached.signature === signature) return cached.entry === null ? [] : [cached.entry];
    try {
      const stored = JSON.parse(readFileSync(filePath, "utf8")) as StoredSummary[];
      const entries = stored.map((item) => fromStoredSummary(item, options.pyramid));
      for (const entry of entries) cache.set(join(filePath, `#${entry.summaryTime}`), { signature, entry });
      return entries;
    } catch {
      return [];
    }
  }

  function read(level: number): SummaryEntry[] {
    const directory = levelDirectory(options.directory, level);
    const entries: SummaryEntry[] = [];
    if (existsSync(directory)) {
      for (const name of readdirSync(directory)) {
        if (!name.endsWith(".json")) continue;
        if (name.startsWith("L") && !name.includes("-")) continue; // 旧数组文件不在这里
        const entry = parseFile(join(directory, name));
        if (!entry) continue;
        if (options.pyramid === "topic") {
          if (entry.topicLabel !== options.topicLabel) continue;
        } else if (entry.topicLabel !== undefined) {
          continue; // 话题摘要不参与时间线的覆盖计算
        }
        entries.push(entry);
      }
    }
    entries.push(...readLegacy(level));
    return entries.sort((left, right) => left.summaryTime.localeCompare(right.summaryTime));
  }

  function levels(): number[] {
    const levelsFound = new Set<number>();
    if (existsSync(options.directory)) {
      for (const name of readdirSync(options.directory)) {
        const match = /^L(\d+)$/.exec(name);
        if (!match) continue;
        const directory = join(options.directory, name);
        const hasEntries = readdirSync(directory).some((file) => file.endsWith(".json"));
        if (hasEntries) levelsFound.add(Number(match[1]));
      }
    }
    // 旧布局也要算进来
    const legacyRoot = join(options.directory, LEGACY_DIRECTORY_BY_PYRAMID[options.pyramid]);
    const legacySegments = [legacyRoot];
    if (options.topicLabel) legacySegments.push(options.topicLabel);
    const legacyDirectory = join(...legacySegments);
    if (existsSync(legacyDirectory)) {
      for (const name of readdirSync(legacyDirectory)) {
        const match = /^L(\d+)\.json$/.exec(name);
        if (!match) continue;
        if (statSync(join(legacyDirectory, name)).size > 2) levelsFound.add(Number(match[1]));
      }
    }
    return [...levelsFound].sort((left, right) => left - right);
  }

  return {
    read,
    levels,
    append(entry) {
      // 文件名由 id 决定，因此「同 id 再 append」是覆盖写。
      // 这是 append-only 不变量（4）的唯一受控例外：话题金字塔的 canonical 摘要
      // 用同一个 id 反复覆盖，把新证据并进同一条 L1；时间线金字塔的 id 带时间戳，
      // 天然不会重复。这里不允许删除、不允许改名，历史 id 始终可引用。
      const directory = levelDirectory(options.directory, entry.level);
      const filePath = join(directory, fileNameOf(entry, entry.level));
      writeFileAtomically(filePath, `${JSON.stringify(toStoredSummary(entry), null, 2)}\n`);
      cache.set(filePath, { signature: `${statSync(filePath).size}:${statSync(filePath).mtimeMs}`, entry });
    },
  };
}
