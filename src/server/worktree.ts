/**
 * git worktree 面板的数据层：列表 / 新建 / 删除。
 *
 * 只是把已有 git 能力包一层；仓库不是 git 仓库时明确报错。
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export interface WorktreeEntry {
  path: string;
  head?: string;
  branch?: string;
  bare?: boolean;
  detached?: boolean;
}

function git(workspace: string, args: string[], timeout = 10_000): string {
  try {
    return execFileSync("git", ["-C", workspace, ...args], {
      encoding: "utf8",
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    const failed = error as { stderr?: string; message?: string };
    throw new Error(`${(failed.stderr ?? failed.message ?? "git 命令失败").trim()}`);
  }
}

export function listWorktrees(workspace: string): WorktreeEntry[] {
  if (!existsSync(join(workspace, ".git"))) throw new Error("当前工作区不是 git 仓库");
  const output = git(workspace, ["worktree", "list", "--porcelain"]);
  const entries: WorktreeEntry[] = [];
  let current: WorktreeEntry | null = null;
  for (const line of output.split("\n")) {
    if (line.startsWith("worktree ")) {
      if (current) entries.push(current);
      current = { path: line.slice("worktree ".length) };
      continue;
    }
    if (!current) continue;
    if (line.startsWith("HEAD ")) current.head = line.slice(5);
    else if (line.startsWith("branch ")) current.branch = line.slice(7).replace(/^refs\/heads\//, "");
    else if (line === "bare") current.bare = true;
    else if (line === "detached") current.detached = true;
  }
  if (current) entries.push(current);
  return entries;
}

export function addWorktree(workspace: string, input: { path: string; branch?: string; newBranch?: boolean }): WorktreeEntry {
  if (!existsSync(join(workspace, ".git"))) throw new Error("当前工作区不是 git 仓库");
  if (!input.path || input.path.trim().length === 0) throw new Error("缺少 worktree 路径");
  const args = ["worktree", "add", input.path];
  if (input.newBranch && input.branch) args.push("-b", input.branch);
  else if (input.branch) args.push(input.branch);
  git(workspace, args, 60_000);
  return listWorktrees(workspace).find((entry) => entry.path === input.path) ?? { path: input.path };
}

export function removeWorktree(workspace: string, path: string): void {
  if (!inputPath(path)) throw new Error("缺少 worktree 路径");
  git(workspace, ["worktree", "remove", path], 60_000);
}

function inputPath(path: string): boolean {
  return typeof path === "string" && path.trim().length > 0;
}
