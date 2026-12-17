/**
 * 插件来源索引：dsh-market 快照优先，拿不到就退回 npm registry 搜索。
 *
 * 市场是"插件来源"，不是要嵌进来的应用。22MB 的完整索引只在显式 refresh()
 * 时下载；日常搜索走 npm registry，快且同源（市场条目本来就指向 npm 包）。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import type { MarketPlugin } from "./types.ts";

export interface MarketOptions {
  cachePath: string;
  /** 可选的完整索引快照文件（本地 JSON）；设置后优先用它。 */
  snapshotPath?: string;
  url?: string;
  npmRegistry?: string;
  fetchImpl?: typeof fetch;
  maxAgeMilliseconds?: number;
}

export interface Market {
  search(query: string, limit: number): Promise<MarketPlugin[]>;
  find(name: string): Promise<MarketPlugin | null>;
  refresh(): Promise<number>;
}

interface CachedIndex {
  fetchedAt: number;
  plugins: MarketPlugin[];
}

/** 随包发布的索引快照：完整索引（15k 条）在受限网络下拉不动，用快照保证搜索可用。 */
const DEFAULT_SNAPSHOT = fileURLToPath(new URL("./market-seed.json.gz", import.meta.url));

function readIndexFile(path: string): string {
  const raw = readFileSync(path);
  return path.endsWith(".gz") ? gunzipSync(raw).toString("utf8") : raw.toString("utf8");
}

function descriptionOf(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim().length > 0) return value.trim().slice(0, 240);
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const text = typeof record.zh === "string" ? record.zh : typeof record.en === "string" ? record.en : "";
    if (text.trim().length > 0) return text.trim().slice(0, 240);
  }
  return undefined;
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((item): item is string => typeof item === "string");
  return items.length > 0 ? items : undefined;
}

function normalizeEntry(value: unknown): MarketPlugin | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const npm = typeof record.npm === "string" ? record.npm.trim() : "";
  if (npm.length === 0) return null;
  const name = typeof record.name === "string" && record.name.trim().length > 0 ? record.name.trim() : npm;
  return {
    name,
    npm,
    ...(typeof record.version === "string" ? { version: record.version } : {}),
    ...(descriptionOf(record.description) ? { description: descriptionOf(record.description) } : {}),
    ...(typeof record.category === "string" ? { category: record.category } : {}),
    ...(stringArray(record.capabilities) ? { capabilities: stringArray(record.capabilities) } : {}),
    ...(typeof record.install === "string" ? { install: record.install } : {}),
    ...(typeof record.page === "string" ? { page: record.page } : {}),
    ...(typeof record.stars === "number" ? { stars: record.stars } : {}),
    ...(typeof record.downloads === "number" ? { downloads: record.downloads } : {}),
  };
}

function indexFromJson(text: string): MarketPlugin[] {
  const parsed = JSON.parse(text) as unknown;
  const list = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" && parsed !== null && Array.isArray((parsed as Record<string, unknown>).plugins)
      ? ((parsed as Record<string, unknown>).plugins as unknown[])
      : [];
  return list.map(normalizeEntry).filter((entry): entry is MarketPlugin => entry !== null);
}

export function createMarket(options: MarketOptions): Market {
  const url = options.url ?? "https://awesome-dsh-plugin.com/plugins.json";
  const registry = (options.npmRegistry ?? "https://registry.npmjs.org").replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxAge = options.maxAgeMilliseconds ?? 24 * 60 * 60 * 1000;
  let memory: CachedIndex | null = null;

  function readCache(): CachedIndex | null {
    if (memory !== null) return memory;
    const candidates = [options.cachePath, options.snapshotPath ?? DEFAULT_SNAPSHOT];
    for (const candidate of candidates) {
      if (!existsSync(candidate)) continue;
      try {
        memory = { fetchedAt: Date.now(), plugins: indexFromJson(readIndexFile(candidate)) };
        if (memory.plugins.length > 0) return memory;
      } catch {
        // 坏缓存当作没有。
      }
    }
    return null;
  }

  function writeCache(index: CachedIndex): void {
    memory = index;
    mkdirSync(dirname(options.cachePath), { recursive: true });
    writeFileSync(options.cachePath, JSON.stringify(index), "utf8");
  }

  async function downloadIndex(): Promise<CachedIndex> {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(180_000) });
    if (!response.ok) throw new Error(`插件市场索引获取失败（HTTP ${response.status}）`);
    const plugins = indexFromJson(await response.text());
    const index: CachedIndex = { fetchedAt: Date.now(), plugins };
    writeCache(index);
    return index;
  }

  async function searchRegistry(query: string, limit: number): Promise<MarketPlugin[]> {
    const text = query.trim().length > 0 ? `${query.trim()} dsh-plugin` : "keywords:dsh-plugin";
    const target = `${registry}/-/v1/search?text=${encodeURIComponent(text)}&size=${String(limit)}`;
    const response = await fetchImpl(target, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`npm 插件搜索失败（HTTP ${response.status}）`);
    const payload = (await response.json()) as { objects?: Array<{ package?: Record<string, unknown> }> };
    const results: MarketPlugin[] = [];
    for (const object of payload.objects ?? []) {
      const pkg = object.package;
      if (!pkg || typeof pkg.name !== "string") continue;
      const name = pkg.name;
      if (!name.includes("dsh") && !name.includes("plugin")) continue;
      results.push({
        name,
        npm: name,
        ...(typeof pkg.version === "string" ? { version: pkg.version } : {}),
        ...(descriptionOf(pkg.description) ? { description: descriptionOf(pkg.description) } : {}),
        ...(typeof pkg.date === "string" ? { page: typeof (pkg.links as Record<string, unknown> | undefined)?.npm === "string" ? String((pkg.links as Record<string, unknown>).npm) : undefined } : {}),
      });
    }
    return results.slice(0, limit);
  }

  return {
    async search(query, limit) {
      const cached = readCache();
      if (cached !== null) {
        const text = query.trim().toLowerCase();
        if (text.length === 0) {
          return [...cached.plugins]
            .sort((left, right) => (right.downloads ?? 0) - (left.downloads ?? 0))
            .slice(0, limit);
        }
        const scored: Array<{ plugin: MarketPlugin; score: number }> = [];
        for (const plugin of cached.plugins) {
          const name = plugin.name.toLowerCase();
          const npm = plugin.npm.toLowerCase();
          const description = (plugin.description ?? "").toLowerCase();
          const category = (plugin.category ?? "").toLowerCase();
          let score = 0;
          if (name === text || npm === text) score = 100;
          else if (name.startsWith(text)) score = 80;
          else if (name.includes(text) || npm.includes(text)) score = 60;
          else if (description.includes(text)) score = 35;
          else if (category.includes(text)) score = 20;
          if (score === 0) continue;
          scored.push({ plugin, score });
        }
        scored.sort((left, right) => right.score - left.score
          || (right.plugin.downloads ?? 0) - (left.plugin.downloads ?? 0)
          || (right.plugin.stars ?? 0) - (left.plugin.stars ?? 0));
        if (scored.length > 0) return scored.slice(0, limit).map((item) => item.plugin);
      }
      return searchRegistry(query, limit);
    },
    async find(name) {
      const cached = readCache();
      if (cached !== null) {
        const text = name.trim().toLowerCase();
        const hit = cached.plugins.find((plugin) => plugin.npm.toLowerCase() === text || plugin.name.toLowerCase() === text);
        if (hit) return hit;
      }
      try {
        const target = `${registry}/${name.startsWith("@") ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name)}`;
        const response = await fetchImpl(target, { signal: AbortSignal.timeout(15_000) });
        if (!response.ok) return null;
        const pkg = (await response.json()) as Record<string, unknown>;
        if (typeof pkg.name !== "string") return null;
        return {
          name: pkg.name,
          npm: pkg.name,
          ...(typeof pkg.version === "string" ? { version: pkg.version } : {}),
          ...(descriptionOf(pkg.description) ? { description: descriptionOf(pkg.description) } : {}),
        };
      } catch {
        return null;
      }
    },
    async refresh() {
      const index = await downloadIndex();
      return index.plugins.length;
    },
  };
}
