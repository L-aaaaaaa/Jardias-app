import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addWorktree, listWorktrees, removeWorktree } from "../src/server/worktree.ts";

function git(cwd: string, args: string[]): void {
  execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
}

test("worktree：列表、新建、删除", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-worktree-"));
  const workspace = join(root, "repo");
  const worktreePath = join(root, "wt");
  execFileSync("git", ["init", "-q", workspace], { stdio: "ignore" });
  git(workspace, ["config", "user.email", "test@example.com"]);
  git(workspace, ["config", "user.name", "Tester"]);
  writeFileSync(join(workspace, "a.txt"), "hello", "utf8");
  git(workspace, ["add", "."]);
  git(workspace, ["commit", "-q", "-m", "init"]);

  const before = listWorktrees(workspace);
  assert.equal(before.length, 1);
  addWorktree(workspace, { path: worktreePath, branch: "wt-branch", newBranch: true });
  const withWorktree = listWorktrees(workspace);
  assert.equal(withWorktree.length, 2);
  const basename = (value: string): string => value.replace(/\\/g, "/").split("/").pop() ?? value;
  assert.ok(withWorktree.some((entry) => basename(entry.path) === basename(worktreePath) && entry.branch === "wt-branch"));
  removeWorktree(workspace, worktreePath);
  assert.equal(listWorktrees(workspace).length, 1);

  const nonRepo = mkdtempSync(join(tmpdir(), "jardias3-not-repo-"));
  assert.throws(() => listWorktrees(nonRepo), /不是 git 仓库/);
});
