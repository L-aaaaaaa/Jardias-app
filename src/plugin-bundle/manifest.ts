/**
 * 读 DSH 插件包的清单与 cordis.patch.yml。
 *
 * 清单字段按 DSH 的 bundle 约定：dsh.bundle.patch 指加载器补丁，
 * dsh.client 声明浏览器半边，exports["./client"] 指客户端入口。
 */

import { existsSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { load as loadYaml } from "js-yaml";
import type { DshManifest, PatchRow } from "./types.ts";

export function readJsonFile(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

export function readManifest(packageDir: string): DshManifest {
  const path = join(packageDir, "package.json");
  if (!existsSync(path)) throw new Error(`插件包缺少 package.json：${packageDir}`);
  const parsed = readJsonFile(path);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`插件包的 package.json 不是对象：${packageDir}`);
  }
  const manifest = parsed as DshManifest;
  if (typeof manifest.name !== "string" || manifest.name.trim().length === 0) throw new Error("插件包缺少 name");
  if (typeof manifest.version !== "string" || manifest.version.trim().length === 0) throw new Error("插件包缺少 version");
  return manifest;
}

function exportPath(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (typeof record.default === "string") return record.default;
    if (typeof record.import === "string") return record.import;
    if (typeof record.require === "string") return record.require;
  }
  return null;
}

export function mainEntryOf(packageDir: string, manifest: DshManifest): string | null {
  const fromExports = exportPath(manifest.exports?.["."]);
  const candidates = [fromExports, manifest.main, "index.js"].filter((item): item is string => typeof item === "string");
  for (const candidate of candidates) {
    const path = resolve(packageDir, candidate);
    if (existsSync(path)) return path;
  }
  return null;
}

export function clientEntryOf(packageDir: string, manifest: DshManifest): string | null {
  const fromExports = exportPath(manifest.exports?.["./client"]);
  const candidates = [fromExports, "client.js", "client/client.js"].filter((item): item is string => typeof item === "string");
  for (const candidate of candidates) {
    const path = resolve(packageDir, candidate);
    if (existsSync(path)) return path;
  }
  return null;
}

export function manifestErrors(packageDir: string, manifest: DshManifest): string[] {
  const errors: string[] = [];
  const patch = manifest.dsh?.bundle?.patch;
  if (typeof patch !== "string" || patch.trim().length === 0) {
    errors.push("清单缺少 dsh.bundle.patch：这不是一个可安装的 DSH bundle");
  } else if (!existsSync(resolve(packageDir, patch))) {
    errors.push(`补丁文件不存在：${patch}`);
  }
  if (mainEntryOf(packageDir, manifest) === null) errors.push("找不到服务端入口（exports[\".\"] / main / index.js）");
  return errors;
}

/** 读取补丁里的 insert 行；不认识的行忽略，不让一个坏包拖垮整个加载。 */
export function readPatchRows(packageDir: string, manifest: DshManifest): PatchRow[] {
  const patch = manifest.dsh?.bundle?.patch;
  if (typeof patch !== "string" || patch.trim().length === 0) return [];
  const path = resolve(packageDir, patch);
  if (!existsSync(path)) throw new Error(`补丁文件不存在：${path}`);
  const parsed = loadYaml(readFileSync(path, "utf8")) as unknown;
  const layers = Array.isArray(parsed) ? parsed : [parsed];
  const rows: PatchRow[] = [];
  for (const layer of layers) {
    if (typeof layer !== "object" || layer === null || Array.isArray(layer)) continue;
    const inserts = (layer as Record<string, unknown>).insert;
    if (!Array.isArray(inserts)) continue;
    for (const insert of inserts) {
      if (typeof insert === "string" && insert.trim().length > 0) {
        rows.push({ id: insert, name: insert });
        continue;
      }
      if (typeof insert !== "object" || insert === null || Array.isArray(insert)) continue;
      const record = insert as Record<string, unknown>;
      const name = typeof record.name === "string" ? record.name : typeof record.id === "string" ? record.id : null;
      if (name === null) continue;
      rows.push({
        id: typeof record.id === "string" ? record.id : name,
        name,
        ...(record.config !== undefined ? { config: record.config } : {}),
      });
    }
  }
  return rows;
}

/** 解析包内相对路径；越界返回 null。 */
export function resolveInsidePackage(packageDir: string, relativePath: string): string | null {
  const root = resolve(packageDir);
  const target = resolve(root, relativePath);
  if (target !== root && !target.startsWith(`${root}${sep}`)) return null;
  return target;
}
