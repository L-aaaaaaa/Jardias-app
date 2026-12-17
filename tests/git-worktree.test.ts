import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createGitTools } from "../src/tool/git-tools.ts";
import { createTestTools, parseTestSummary } from "../src/tool/test-runner.ts";
import type { ToolContext } from "../src/tool/registry.ts";

function createRepository(): string {
  const root = mkdtempSync(join(tmpdir(), "jardias3-git-"));
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git(["init", "-b", "main"]);
  git(["-c", "user.name=测试", "-c", "user.email=test@local", "commit", "--allow-empty", "-m", "初始提交"]);
  writeFileSync(join(root, "README.md"), "# 主仓库\n", "utf8");
  return root;
}

function toolOf(root: string, name: string) {
  const tools = [...createGitTools({ rootDirectory: root }), ...createTestTools({ rootDirectory: root })];
  const tool = tools.find((item) => item.name === name);
  if (!tool) throw new Error(`没有工具 ${name}`);
  return tool;
}

const CONTEXT = { characterName: "测试" } as ToolContext;

test("worktree：创建、列出、移除工作区", async () => {
  const root = createRepository();
  const add = await toolOf(root, "git_worktree").invoke(CONTEXT, {
    action: "add",
    path: "bodies/wt-1",
    branch: "exp/wt-1",
  });
  assert.equal(add.ok, true, add.text);
  assert.ok(existsSync(join(root, "bodies/wt-1")));

  const listed = await toolOf(root, "git_worktree").invoke(CONTEXT, { action: "list" });
  assert.match(listed.text, /exp\/wt-1/);

  // worktree 里改文件并提交，主仓库不受影响
  writeFileSync(join(root, "bodies/wt-1/feature.txt"), "worktree 改动\n", "utf8");
  const worktreeTools = createGitTools({ rootDirectory: join(root, "bodies/wt-1") });
  const commit = await worktreeTools.find((item) => item.name === "git_commit")!.invoke(CONTEXT, { message: "worktree：加一个特性文件" });
  assert.equal(commit.ok, true, commit.text);
  const status = await toolOf(root, "git_status").invoke(CONTEXT, {});
  assert.doesNotMatch(status.text, /feature\.txt/, "主仓库不该看到 worktree 里的改动");

  const removed = await toolOf(root, "git_worktree").invoke(CONTEXT, { action: "remove", path: "bodies/wt-1" });
  assert.equal(removed.ok, true, removed.text);
  assert.equal(existsSync(join(root, "bodies/wt-1")), false);
});

test("worktree：分支名非法与路径已存在都被拒绝", async () => {
  const root = createRepository();
  const bad = await toolOf(root, "git_worktree").invoke(CONTEXT, { action: "add", path: "bodies/x", branch: "非法 分支" });
  assert.equal(bad.ok, false);
  mkdirSync(join(root, "bodies"), { recursive: true });
  const dup = await toolOf(root, "git_worktree").invoke(CONTEXT, { action: "add", path: "bodies", branch: "ok" });
  assert.equal(dup.ok, false);
});

test("run_tests：解析通过数与失败数，失败时列出用例名", async () => {
  const root = createRepository();
  mkdirSync(join(root, "tests"), { recursive: true });
  writeFileSync(
    join(root, "tests", "ok.test.js"),
    'import { test } from "node:test";\ntest("通过", () => {});\n',
    "utf8",
  );
  const passing = await toolOf(root, "run_tests").invoke(CONTEXT, { path: "tests" });
  assert.equal(passing.ok, true, passing.text);
  assert.match(passing.text, /测试通过 1 项/);

  writeFileSync(
    join(root, "tests", "bad.test.js"),
    'import { test } from "node:test";\nimport assert from "node:assert";\ntest("失败用例", () => { assert.equal(1, 2); });\n',
    "utf8",
  );
  const failing = await toolOf(root, "run_tests").invoke(CONTEXT, { path: "tests" });
  assert.equal(failing.ok, false);
  assert.match(failing.text, /失败 1 项/);
  assert.match(failing.text, /失败用例/);
});

test("测试输出解析：兼容两种报告格式", () => {
  const spec = "ℹ tests 3\nℹ pass 2\nℹ fail 1\n";
  assert.deepEqual(parseTestSummary(spec), { pass: 2, fail: 1, failures: [] });
  const tap = "# tests 3\n# pass 3\n# fail 0\n";
  assert.deepEqual(parseTestSummary(tap), { pass: 3, fail: 0, failures: [] });
});
