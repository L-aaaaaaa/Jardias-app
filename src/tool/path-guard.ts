/**
 * 路径预检：把"字面路径"升级成"真实路径"再判越界。
 *
 * 为什么需要它：`resolveInsideRoot` 只做字符串前缀比较，工作区里一个指向外部的
 * junction / symlink 就能把任意系统文件伪装成"工作区内的文件"。凡是把路径交给
 * 外部（浏览器上传、子进程、插件）之前，都应该先用这里的函数，而不是只靠字面判定。
 *
 * 做不到的：硬链接（同一 inode 的另一条路径）realpath 看不出来。Windows 上普通
 * 用户建硬链接受限，但这是真实盲区，已知不解决。
 */

import { existsSync, realpathSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { rootPath } from "./workspace.ts";
import type { RootDirectory } from "./workspace.ts";

export interface PathGuardOptions {
  /** 白名单目录（偏好里的额外可访问目录）。 */
  allowedPaths?: string[];
  /** 只允许文件，不允许目录。 */
  mustBeFile?: boolean;
  /** 单文件字节上限；超过直接拒绝。 */
  maxBytes?: number;
}

export interface PathGuardResult {
  /** 解析后的真实绝对路径（已跟随符号链接）。 */
  realPath: string;
  /** 命中的是工作区还是某个白名单目录（便于提示与审计）。 */
  scope: "workspace" | "allowed";
  /** 文件大小（字节）；目录或stat失败时为 undefined。 */
  bytes?: number;
}

/** 路径不存在时 realpathSync 会抛 ENOENT：那一层就按字面 resolve 判定。 */
function realpathIfExists(path: string): string {
  if (!existsSync(path)) return resolve(path);
  try {
    return realpathSync.native(path);
  } catch {
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  }
}

function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(`${root}${sep}`);
}

/**
 * 解析并校验一个路径：真实路径必须落在（真实化的）工作区或白名单目录内。
 * 失败抛中文错误，带上"实际解析到"便于排查，调用方统一 catch 成 `ok:false`。
 */
export function assertRealPathInside(
  rootDirectory: RootDirectory,
  relativePath: string,
  options: PathGuardOptions = {},
): PathGuardResult {
  const raw = String(relativePath ?? "").trim();
  if (raw.length === 0) throw new Error("路径不能为空");

  // 根目录本身也要 realpath：工作区自己可能就是一条 junction（用户把 workspace 链到别处）。
  const rootReal = realpathIfExists(resolve(rootPath(rootDirectory)));
  const allowedReal = (options.allowedPaths ?? [])
    .filter((entry) => typeof entry === "string" && entry.trim().length > 0)
    .map((entry) => realpathIfExists(resolve(entry)));

  const targetReal = realpathIfExists(resolve(rootReal, raw));

  let scope: "workspace" | "allowed" | null = null;
  if (isInside(rootReal, targetReal)) scope = "workspace";
  else if (allowedReal.some((entry) => isInside(entry, targetReal))) scope = "allowed";

  if (!scope) {
    // 字面在工作区内、真实路径却在外面：这是符号链接逃逸，单独报，便于区分"普通越界"。
    const literal = resolve(rootReal, raw);
    const literalInside = isInside(rootReal, literal) || allowedReal.some((entry) => isInside(entry, literal));
    const detail = literalInside
      ? `（字面路径在工作区内，但它是指向 ${targetReal} 的符号链接）`
      : `（实际解析到 ${targetReal}）`;
    const hint = allowedReal.length > 0
      ? `不在工作区或白名单内（白名单：${allowedReal.join("、")}）`
      : "不在工作区内";
    throw new Error(`路径越界：${raw} ${hint}${detail}`);
  }

  if (!existsSync(targetReal)) throw new Error(`文件不存在：${raw}`);

  const stats = statSync(targetReal);
  if (options.mustBeFile && !stats.isFile()) throw new Error(`不是文件：${raw}`);

  if (typeof options.maxBytes === "number" && Number.isFinite(options.maxBytes) && stats.isFile()) {
    if (stats.size > options.maxBytes) {
      const limit = Math.round(options.maxBytes / 1024 / 1024);
      const actual = (stats.size / 1024 / 1024).toFixed(1);
      throw new Error(`文件过大：${raw} 是 ${actual}MB，上限 ${limit}MB`);
    }
  }

  return { realPath: targetReal, scope, ...(stats.isFile() ? { bytes: stats.size } : {}) };
}
