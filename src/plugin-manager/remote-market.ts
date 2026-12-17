/**
 * 远端插件市场：索引 → 下载单文件插件 → 校验 sha256 → 安装启用。
 *
 * 只接受"单入口 JS + manifest"的简单包；校验失败的包直接拒绝，不装。
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InstalledPlugin, PluginManager } from "./plugin-manager.ts";

export interface MarketEntry {
  id: string;
  name: string;
  version: string;
  description?: string;
  /** 入口 JS 的下载地址。 */
  entryUrl: string;
  /** 可选：sha256（hex）校验。 */
  sha256?: string;
}

export interface RemoteMarket {
  list(url: string): Promise<MarketEntry[]>;
  install(url: string, id: string): Promise<InstalledPlugin>;
}

export interface RemoteMarketOptions {
  plugins: PluginManager;
  rootDirectory: string;
  fetchImpl?: typeof fetch;
}

function validateEntry(value: unknown): MarketEntry | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(record.id)) return null;
  if (typeof record.name !== "string" || typeof record.version !== "string") return null;
  if (typeof record.entryUrl !== "string" || !/^https?:\/\//.test(record.entryUrl)) return null;
  return {
    id: record.id,
    name: record.name,
    version: record.version,
    entryUrl: record.entryUrl,
    ...(typeof record.description === "string" ? { description: record.description } : {}),
    ...(typeof record.sha256 === "string" ? { sha256: record.sha256.toLowerCase() } : {}),
  };
}

export function createRemoteMarket(options: RemoteMarketOptions): RemoteMarket {
  const fetchImpl = options.fetchImpl ?? fetch;

  async function fetchIndex(url: string): Promise<MarketEntry[]> {
    if (!/^https?:\/\//.test(url)) throw new Error("市场地址必须是 http(s) URL");
    const response = await fetchImpl(url);
    if (!response.ok) throw new Error(`市场索引获取失败（HTTP ${response.status}）`);
    const parsed = (await response.json()) as unknown;
    const entries = Array.isArray(parsed) ? parsed : typeof parsed === "object" && parsed !== null && Array.isArray((parsed as Record<string, unknown>).plugins)
      ? (parsed as Record<string, unknown>).plugins as unknown[]
      : [];
    return entries.map(validateEntry).filter((entry): entry is MarketEntry => entry !== null);
  }

  return {
    list: fetchIndex,
    async install(url, id) {
      const entries = await fetchIndex(url);
      const entry = entries.find((item) => item.id === id);
      if (!entry) throw new Error(`市场里没有插件：${id}`);
      const response = await fetchImpl(entry.entryUrl);
      if (!response.ok) throw new Error(`插件下载失败（HTTP ${response.status}）`);
      const code = await response.text();
      if (code.trim().length === 0) throw new Error("插件内容为空");
      if (code.includes("require(") || code.includes("import ")) {
        throw new Error("远端市场只接受单文件浏览器插件（不允许 require/import）");
      }
      if (entry.sha256) {
        const digest = createHash("sha256").update(code).digest("hex");
        if (digest !== entry.sha256) throw new Error("插件 sha256 校验失败，已拒绝安装");
      }
      const target = join(options.rootDirectory, "installed", entry.id);
      if (existsSync(target)) rmSync(target, { recursive: true, force: true });
      mkdirSync(target, { recursive: true });
      writeFileSync(
        join(target, "jardias-plugin.json"),
        `${JSON.stringify(
          {
            id: entry.id,
            name: entry.name,
            version: entry.version,
            ...(entry.description ? { description: entry.description } : {}),
            entry: "index.js",
            source: entry.entryUrl,
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      writeFileSync(join(target, "index.js"), code, "utf8");
      // 通过插件管理器做一次可见性校验，再启用。
      try {
        readFileSync(join(target, "jardias-plugin.json"), "utf8");
      } catch {
        throw new Error("安装后读不到 manifest");
      }
      return options.plugins.enable(entry.id, true);
    },
  };
}
