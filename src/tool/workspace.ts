/**
 * 工作区路径约束：所有文件工具只能在工作区根目录内活动。
 *
 * 这不是沙箱，只是最低限度的越界防护；真正的隔离（进程 / 权限）留到接入
 * DSH 式沙箱时再做，这里先把"能碰到哪里"钉死。
 *
 * 白名单：用户可以在偏好里额外开放几个绝对目录（例如宿主仓库），
 * 让文件工具把它们和工作区同等对待。开放的是"能寻址"，不是"能免审批"：
 * 写操作照样要走审批。
 */

import { resolve, sep } from "node:path";

/** 工具根目录：固定路径或"当前工作区"取值的回调（多工作区切换用）。 */
export type RootDirectory = string | (() => string);

export function rootPath(root: RootDirectory): string {
  return typeof root === "function" ? root() : root;
}

function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(`${root}${sep}`);
}

/**
 * 解析一个工具路径：先按工作区根解析，落在工作区或任一白名单目录里才算合法。
 * 传绝对路径时 `resolve(root, absolutePath)` 会直接得到那个绝对路径，同样按白名单判定。
 */
export function resolveInsideRoot(
  rootDirectory: RootDirectory,
  relativePath: string,
  allowedDirectories: string[] = [],
): string {
  const root = resolve(rootPath(rootDirectory));
  const resolved = resolve(root, relativePath);
  if (isInside(root, resolved)) return resolved;
  for (const directory of allowedDirectories) {
    const allowed = resolve(directory);
    if (allowed.length > 0 && isInside(allowed, resolved)) return resolved;
  }
  const hint = allowedDirectories.length > 0
    ? `不在工作区或白名单内（白名单：${allowedDirectories.join("、")}）`
    : "不在工作区内";
  throw new Error(`路径越界：${relativePath} ${hint}`);
}

export function toRelative(rootDirectory: string, absolutePath: string): string {
  const root = resolve(rootDirectory);
  return absolutePath.slice(root.length + 1).split(sep).join("/");
}
