/**
 * 插件市场：本地插件包安装、启停、卸载；重启后由 /plugins/installed.js 加载。
 *
 * 插件包结构：
 *   jardias-plugin.json  { id, name, version, description, entry }
 *   index.js             调用 window.Jardias.register(...)
 */

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  entry?: string;
}

export interface InstalledPlugin extends PluginManifest {
  enabled: boolean;
  directory: string;
}

export interface PluginManager {
  list(): InstalledPlugin[];
  catalog(): Array<PluginManifest & { source: string }>;
  install(source: string): InstalledPlugin;
  enable(id: string, enabled: boolean): InstalledPlugin;
  remove(id: string): boolean;
  enabledScripts(): string;
  /** 单个插件的入口脚本（未安装或读不到返回 null），用于运行时热加载。 */
  scriptOf(id: string): string | null;
  /** 首次启动时把仓库自带（builtin）插件装好并启用；只装一次，之后尊重用户启停/卸载。 */
  seedBuiltins(): InstalledPlugin[];
}

interface State {
  enabled: string[];
  /** 已由 seedBuiltins 处理过的内置插件，避免用户卸载/停用后被重新装回。 */
  seeded?: string[];
}

export function createPluginManager(rootDirectory: string): PluginManager {
  const installedDirectory = join(rootDirectory, "installed");
  const statePath = join(rootDirectory, "state.json");
  mkdirSync(installedDirectory, { recursive: true });

  function readState(): State {
    if (!existsSync(statePath)) return { enabled: [] };
    try {
      const parsed = JSON.parse(readFileSync(statePath, "utf8")) as State;
      return {
        enabled: Array.isArray(parsed.enabled) ? parsed.enabled : [],
        ...(Array.isArray(parsed.seeded) ? { seeded: parsed.seeded.filter((item) => typeof item === "string") } : {}),
      };
    } catch {
      return { enabled: [] };
    }
  }

  function writeState(state: State): void {
    writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  }

  function manifestOf(directory: string): PluginManifest {
    const file = join(directory, "jardias-plugin.json");
    if (!existsSync(file)) throw new Error(`插件缺少 jardias-plugin.json：${directory}`);
    const parsed = JSON.parse(readFileSync(file, "utf8")) as PluginManifest;
    if (!parsed.id || !/^[a-z0-9][a-z0-9-]*$/.test(parsed.id)) throw new Error("插件 id 不合法");
    if (!parsed.name || !parsed.version) throw new Error("插件必须声明 name/version");
    return parsed;
  }

  function pluginOf(directory: string): InstalledPlugin {
    const manifest = manifestOf(directory);
    return {
      ...manifest,
      entry: manifest.entry ?? "index.js",
      enabled: readState().enabled.includes(manifest.id),
      directory,
    };
  }

  function list(): InstalledPlugin[] {
    return readdirSync(installedDirectory)
      .map((name) => join(installedDirectory, name))
      .filter((directory) => {
        try {
          return statSync(directory).isDirectory() && existsSync(join(directory, "jardias-plugin.json"));
        } catch {
          return false;
        }
      })
      .map((directory) => {
        try {
          return pluginOf(directory);
        } catch {
          return null;
        }
      })
      .filter((plugin): plugin is InstalledPlugin => Boolean(plugin));
  }

  function catalog(): Array<PluginManifest & { source: string }> {
    const path = join(rootDirectory, "catalog.json");
    if (!existsSync(path)) return [];
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as Array<PluginManifest & { source: string }>;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function install(source: string): InstalledPlugin {
    const entry = catalog().find((item) => item.id === source || item.name === source);
    const candidate = entry?.source ?? source;
    const directory = resolve(candidate);
    if (!existsSync(directory) || !statSync(directory).isDirectory()) throw new Error(`插件源不存在：${candidate}`);
    const manifest = manifestOf(directory);
    const target = join(installedDirectory, manifest.id);
    if (existsSync(target)) rmSync(target, { recursive: true, force: true });
    cpSync(directory, target, { recursive: true });
    const state = readState();
    if (!state.enabled.includes(manifest.id)) {
      state.enabled.push(manifest.id);
      writeState(state);
    }
    return pluginOf(target);
  }

  function enable(id: string, enabled: boolean): InstalledPlugin {
    const target = join(installedDirectory, id);
    if (!existsSync(target)) throw new Error(`插件未安装：${id}`);
    const plugin = pluginOf(target);
    const state = readState();
    state.enabled = enabled
      ? [...new Set([...state.enabled, id])]
      : state.enabled.filter((item) => item !== id);
    writeState(state);
    return { ...plugin, enabled };
  }

  function remove(id: string): boolean {
    const target = join(installedDirectory, id);
    if (!existsSync(target)) return false;
    rmSync(target, { recursive: true, force: true });
    const state = readState();
    state.enabled = state.enabled.filter((item) => item !== id);
    writeState(state);
    return true;
  }

  function enabledScripts(): string {
    return list()
      .filter((plugin) => plugin.enabled)
      .map((plugin) => {
        const file = join(plugin.directory, plugin.entry ?? "index.js");
        if (!existsSync(file)) return "";
        return `/* plugin: ${plugin.id} */\n${readFileSync(file, "utf8")}`;
      })
      .filter(Boolean)
      .join("\n\n");
  }

  function scriptOf(id: string): string | null {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) return null;
    const directory = join(installedDirectory, id);
    if (!existsSync(directory)) return null;
    try {
      const plugin = pluginOf(directory);
      const file = join(directory, plugin.entry ?? "index.js");
      return existsSync(file) ? readFileSync(file, "utf8") : null;
    } catch {
      return null;
    }
  }

  function isBuiltinSource(source: string): boolean {
    const resolved = resolve(source).split(/[\\/]/);
    return resolved.includes("builtin");
  }

  function seedBuiltins(): InstalledPlugin[] {
    const seeded = readState().seeded ?? [];
    const seededSet = new Set(seeded);
    const added: InstalledPlugin[] = [];
    for (const entry of catalog()) {
      if (!isBuiltinSource(entry.source) || seededSet.has(entry.id)) continue;
      try {
        // 已经安装过就只补标记，不重复复制。
        const target = join(installedDirectory, entry.id);
        const plugin = existsSync(target) ? pluginOf(target) : install(entry.id);
        seededSet.add(entry.id);
        added.push(plugin);
      } catch {
        // 单个内置插件坏了不影响启动。
      }
    }
    if (seededSet.size !== seeded.length) {
      const state = readState();
      state.seeded = [...seededSet];
      writeState(state);
    }
    return added;
  }

  return { list, catalog, install, enable, remove, enabledScripts, scriptOf, seedBuiltins };
}
