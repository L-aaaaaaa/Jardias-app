/**
 * DSH bundle 安装器：npm 包或本地目录 → plugins/dsh 下的安装槽。
 *
 * 安装只负责"把包放到磁盘、记下清单与入口"；加载/卸载由 host.ts 做。
 */

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";
import { clientEntryOf, mainEntryOf, manifestErrors, readManifest } from "./manifest.ts";
import type { InstalledBundle } from "./types.ts";

export interface BundleStore {
  rootDirectory: string;
  list(): InstalledBundle[];
  get(id: string): InstalledBundle | null;
  installNpm(spec: string): InstalledBundle;
  installLocal(source: string): InstalledBundle;
  /** 随仓库发布的 bundle：首次启动装一次，之后尊重用户的卸载与停用。 */
  seedBuiltins(sources: string[]): InstalledBundle[];
  setEnabled(id: string, enabled: boolean): InstalledBundle;
  remove(id: string): boolean;
}

export interface BundleStoreOptions {
  rootDirectory: string;
  npmRegistry?: string;
}

interface StoreState {
  version: 1;
  bundles: InstalledBundle[];
  /** 已处理过 seedBuiltins 的包名，避免用户卸载后又被装回来。 */
  seeded?: string[];
}

function statePathOf(rootDirectory: string): string {
  return join(rootDirectory, "state.json");
}

function readState(rootDirectory: string): StoreState {
  const path = statePathOf(rootDirectory);
  if (!existsSync(path)) return { version: 1, bundles: [] };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { version: 1, bundles: [] };
    const record = parsed as Record<string, unknown>;
    const bundles = Array.isArray(record.bundles) ? record.bundles : [];
    const state: StoreState = {
      version: 1,
      bundles: bundles.filter((item): item is InstalledBundle => typeof item === "object" && item !== null
        && typeof (item as Record<string, unknown>).id === "string"
        && typeof (item as Record<string, unknown>).packageDir === "string"),
    };
    if (Array.isArray(record.seeded)) {
      state.seeded = record.seeded.filter((item): item is string => typeof item === "string");
    }
    return state;
  } catch {
    return { version: 1, bundles: [] };
  }
}

function writeState(rootDirectory: string, state: StoreState): void {
  mkdirSync(rootDirectory, { recursive: true });
  writeFileAtomically(statePathOf(rootDirectory), `${JSON.stringify(state, null, 2)}\n`);
}

export function slugOf(packageName: string): string {
  const slug = packageName.toLowerCase().replace(/^@/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "plugin";
}

function packageNameOf(spec: string): string {
  const at = spec.lastIndexOf("@");
  if (at > 0) return spec.slice(0, at);
  return spec;
}

function assertNpmSpec(spec: string): void {
  const trimmed = spec.trim();
  if (trimmed.length === 0 || trimmed.startsWith("-") || /\s/.test(trimmed)) {
    throw new Error(`不是合法的 npm 规格：${spec}`);
  }
  if (!/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(@[^\s]+)?$/i.test(trimmed)) {
    throw new Error(`不是合法的 npm 规格：${spec}`);
  }
}

function runNpm(cwd: string, args: string[], registry: string | undefined): void {
  const fullArgs = [
    "install",
    ...args,
    "--no-audit",
    "--no-fund",
    "--ignore-scripts",
    "--legacy-peer-deps",
    ...(registry ? ["--registry", registry] : []),
  ];
  const command = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(command, fullArgs, {
    cwd,
    encoding: "utf8",
    timeout: 300_000,
    shell: process.platform === "win32",
  });
  if (result.error) throw new Error(`npm 安装失败：${result.error.message}`);
  if (result.status !== 0) {
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim().slice(-2000);
    throw new Error(`npm 安装失败（退出码 ${result.status ?? "unknown"}）：${output}`);
  }
}

function bundleOf(packageDir: string, directory: string, source: string): InstalledBundle {
  const manifest = readManifest(packageDir);
  const errors = manifestErrors(packageDir, manifest);
  if (errors.length > 0) throw new Error(`插件包不合法：${errors.join("；")}`);
  return {
    id: manifest.name,
    slug: slugOf(manifest.name),
    version: manifest.version,
    ...(manifest.description ? { description: manifest.description } : {}),
    packageDir,
    directory,
    enabled: true,
    source,
    installedAt: new Date().toISOString(),
    clientEntry: clientEntryOf(packageDir, manifest),
    serverEntry: mainEntryOf(packageDir, manifest),
  };
}

function copyFilter(path: string): boolean {
  return !/[\\/](node_modules|\.git)([\\/]|$)/.test(path);
}

export function createBundleStore(options: BundleStoreOptions): BundleStore {
  const rootDirectory = resolve(options.rootDirectory);
  const registry = options.npmRegistry ?? process.env.JARDIAS_NPM_REGISTRY;

  function save(bundle: InstalledBundle): InstalledBundle {
    const state = readState(rootDirectory);
    const index = state.bundles.findIndex((item) => item.id === bundle.id);
    if (index === -1) state.bundles.push(bundle);
    else state.bundles[index] = bundle;
    writeState(rootDirectory, state);
    return bundle;
  }

  function markSeeded(packageName: string): void {
    const state = readState(rootDirectory);
    const seeded = new Set(state.seeded ?? []);
    if (seeded.has(packageName)) return;
    seeded.add(packageName);
    state.seeded = [...seeded];
    writeState(rootDirectory, state);
  }

  function installLocal(source: string): InstalledBundle {
    const resolved = resolve(source);
    if (!existsSync(resolved) || !statSync(resolved).isDirectory()) throw new Error(`插件目录不存在：${source}`);
    if (!existsSync(join(resolved, "package.json"))) throw new Error(`插件目录缺少 package.json：${source}`);
    const manifest = readManifest(resolved);
    const slug = slugOf(manifest.name);
    const directory = join(rootDirectory, "local", slug);
    const packageDir = join(directory, "package");
    if (existsSync(directory)) rmSync(directory, { recursive: true, force: true });
    mkdirSync(packageDir, { recursive: true });
    cpSync(resolved, packageDir, { recursive: true, filter: copyFilter });
    const copiedManifest = readManifest(packageDir);
    const dependencies = copiedManifest as unknown as Record<string, unknown>;
    if (dependencies.dependencies && Object.keys(dependencies.dependencies as object).length > 0) {
      runNpm(packageDir, [], registry);
    }
    const bundle = bundleOf(packageDir, directory, resolved);
    return save(bundle);
  }

  return {
    rootDirectory,
    list() {
      return readState(rootDirectory).bundles.filter((bundle) => existsSync(bundle.packageDir));
    },
    get(id) {
      return this.list().find((bundle) => bundle.id === id) ?? null;
    },
    installNpm(spec) {
      assertNpmSpec(spec);
      const packageName = packageNameOf(spec);
      const slug = slugOf(packageName);
      const directory = join(rootDirectory, "npm", slug);
      mkdirSync(directory, { recursive: true });
      const manifestPath = join(directory, "package.json");
      if (!existsSync(manifestPath)) {
        writeFileSync(manifestPath, `${JSON.stringify({ name: `jardias3-plugin-${slug}`, private: true }, null, 2)}\n`, "utf8");
      }
      runNpm(directory, [spec], registry);
      const packageDir = join(directory, "node_modules", ...packageNameOf(spec).split("/"));
      if (!existsSync(packageDir)) throw new Error(`安装后找不到插件包目录：${packageDir}`);
      const bundle = bundleOf(packageDir, directory, spec);
      return save(bundle);
    },
    installLocal,
    seedBuiltins(sources) {
      const seeded = new Set(readState(rootDirectory).seeded ?? []);
      const added: InstalledBundle[] = [];
      for (const source of sources) {
        const resolved = resolve(source);
        if (!existsSync(join(resolved, "package.json"))) continue;
        let name: string;
        try {
          name = readManifest(resolved).name;
        } catch {
          continue;
        }
        if (seeded.has(name)) continue;
        try {
          added.push(installLocal(resolved));
        } catch {
          // 装失败留到下次启动再试，不把它记成已处理。
          continue;
        }
        markSeeded(name);
      }
      return added;
    },
    setEnabled(id, enabled) {
      const state = readState(rootDirectory);
      const bundle = state.bundles.find((item) => item.id === id);
      if (!bundle) throw new Error(`插件未安装：${id}`);
      bundle.enabled = enabled;
      writeState(rootDirectory, state);
      return bundle;
    },
    remove(id) {
      const state = readState(rootDirectory);
      const bundle = state.bundles.find((item) => item.id === id);
      if (!bundle) return false;
      if (existsSync(bundle.directory)) rmSync(bundle.directory, { recursive: true, force: true });
      state.bundles = state.bundles.filter((item) => item.id !== id);
      writeState(rootDirectory, state);
      return true;
    },
  };
}
