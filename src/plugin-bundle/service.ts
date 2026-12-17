/**
 * 插件服务门面：安装器 + 市场索引 + 运行层。
 *
 * 角色工具和 HTTP 接口都只依赖这一层，不直接碰 Cordis。
 */

import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { createPluginHost } from "./host.ts";
import type { PluginHost } from "./host.ts";
import { createMarket } from "./market.ts";
import type { Market } from "./market.ts";
import { createBundleStore } from "./store.ts";
import type { BundleStore } from "./store.ts";
import type { InstalledBundle, MarketPlugin, PluginStatus } from "./types.ts";

export interface PluginService {
  store: BundleStore;
  market: Market;
  host: PluginHost;
  list(): InstalledBundle[];
  install(source: string): Promise<InstalledBundle>;
  /** 随仓库发布的 bundle 首次启动安装；返回本次新装的条目。 */
  seedBuiltins(sources: string[]): Promise<InstalledBundle[]>;
  setEnabled(id: string, enabled: boolean): Promise<InstalledBundle>;
  remove(id: string): Promise<boolean>;
  search(query: string, limit: number): Promise<MarketPlugin[]>;
  status(): PluginStatus;
}

export interface PluginServiceOptions {
  rootDirectory: string;
  /** 角色写插件的工作区；相对路径按这里解析。 */
  workspacePath: () => string;
  marketUrl?: string;
  npmRegistry?: string;
  fetchImpl?: typeof fetch;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export async function createPluginService(options: PluginServiceOptions): Promise<PluginService> {
  const store = createBundleStore({
    rootDirectory: options.rootDirectory,
    ...(options.npmRegistry ? { npmRegistry: options.npmRegistry } : {}),
  });
  const market = createMarket({
    cachePath: join(options.rootDirectory, "market.json"),
    ...(process.env.JARDIAS_PLUGIN_MARKET_FILE ? { snapshotPath: process.env.JARDIAS_PLUGIN_MARKET_FILE } : {}),
    ...(options.marketUrl ? { url: options.marketUrl } : {}),
    ...(options.npmRegistry ? { npmRegistry: options.npmRegistry } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  const host = await createPluginHost({ store });

  function resolveLocal(source: string): string | null {
    const trimmed = source.trim();
    if (trimmed.length === 0) return null;
    const direct = resolve(trimmed);
    if (isDirectory(direct) && existsSync(join(direct, "package.json"))) return direct;
    if (/^[a-z0-9][a-z0-9._-]*$/i.test(trimmed) && !/[\\/]/.test(trimmed)) return null;
    const fromWorkspace = resolve(options.workspacePath(), trimmed);
    if (isDirectory(fromWorkspace) && existsSync(join(fromWorkspace, "package.json"))) return fromWorkspace;
    return null;
  }

  async function install(source: string): Promise<InstalledBundle> {
    const local = resolveLocal(source);
    let bundle: InstalledBundle;
    if (local !== null) {
      bundle = store.installLocal(local);
    } else if (/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(@[^\s]+)?$/i.test(source.trim())) {
      // 看起来就是 npm 规格：直接装，失败再回退到市场条目。
      try {
        bundle = store.installNpm(source.trim());
      } catch (error) {
        const hit = await market.find(source);
        if (!hit || hit.npm === source.trim()) throw error;
        bundle = store.installNpm(hit.npm);
      }
    } else {
      const hit = await market.find(source);
      bundle = store.installNpm(hit?.npm ?? source);
    }
    await host.reload();
    return bundle;
  }

  return {
    store,
    market,
    host,
    list() {
      return store.list();
    },
    install,
    async seedBuiltins(sources) {
      const added = store.seedBuiltins(sources);
      if (added.length > 0) await host.reload();
      return added;
    },
    async setEnabled(id, enabled) {
      const bundle = store.setEnabled(id, enabled);
      await host.reload();
      return bundle;
    },
    async remove(id) {
      const removed = store.remove(id);
      if (removed) await host.reload();
      return removed;
    },
    search(query, limit) {
      return market.search(query, limit);
    },
    status() {
      return host.status();
    },
  };
}
