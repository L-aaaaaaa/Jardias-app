import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExperienceService } from "../src/plugins/experience-plugin.ts";
import { createFileTools } from "../src/tool/file-tools.ts";
import { createGitTools } from "../src/tool/git-tools.ts";
import { createToolRegistry } from "../src/tool/registry.ts";
import type { ToolContext, ToolRegistry } from "../src/tool/registry.ts";
import { resolveInsideRoot } from "../src/tool/workspace.ts";

const context = { characterName: "测试", experience: {} as ExperienceService } satisfies ToolContext;

function createWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), "jardias3-workspace-"));
  writeFileSync(join(root, "说明.md"), "这是工作区说明。", "utf8");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "main.ts"), "export const answer = 42;", "utf8");
  return root;
}

function registryWithFiles(root: string): ToolRegistry {
  return createToolRegistry(createFileTools({ rootDirectory: root }));
}

test("路径约束：越界路径被拒绝", () => {
  const root = createWorkspace();
  assert.throws(() => resolveInsideRoot(root, "../secret"), /路径越界/);
  assert.throws(() => resolveInsideRoot(root, "src/../../secret"), /路径越界/);
  assert.equal(resolveInsideRoot(root, "src/main.ts").endsWith("main.ts"), true);
});

test("路径白名单：白名单目录与工作区同等对待，其余仍然越界", () => {
  const root = createWorkspace();
  const outside = mkdtempSync(join(tmpdir(), "jardias3-whitelist-"));
  writeFileSync(join(outside, "source.ts"), "export const x = 1;\n", "utf8");

  const allowed = resolveInsideRoot(root, join(outside, "source.ts"), [outside]);
  assert.equal(allowed, join(outside, "source.ts"));
  // 白名单之外的同级目录不能借道进去
  assert.throws(() => resolveInsideRoot(root, join(tmpdir(), "other", "secret.txt"), [outside]), /路径越界/);
  assert.throws(() => resolveInsideRoot(root, join(tmpdir(), "other"), [outside]), /白名单/);
});

test("文件工具：列目录与读文件", async () => {
  const root = createWorkspace();
  const registry = registryWithFiles(root);
  const listed = await registry.invoke("get_directory_tree", context, { depth: 0 });
  assert.equal(listed.ok, true);
  assert.match(listed.text, /\[目录\] src/);
  assert.match(listed.text, /\[文件\] 说明\.md/);

  const read = await registry.invoke("read_file", context, { path: "src/main.ts" });
  assert.equal(read.ok, true);
  assert.match(read.text, /answer = 42/);

  const missing = await registry.invoke("get_directory_tree", context, { path: "nope" });
  assert.equal(missing.ok, false);
  assert.match(missing.text, /目录不存在/);

  const traversal = await registry.invoke("read_file", context, { path: "../secret.txt" });
  assert.equal(traversal.ok, false);
  assert.match(traversal.text, /路径越界/);
});

test("文件工具：白名单目录可读，未列入的目录仍然拒绝", async () => {
  const root = createWorkspace();
  const outside = mkdtempSync(join(tmpdir(), "jardias3-whitelist-read-"));
  writeFileSync(join(outside, "source.ts"), "export const outside = 1;\n", "utf8");
  const other = mkdtempSync(join(tmpdir(), "jardias3-no-whitelist-"));
  writeFileSync(join(other, "secret.txt"), "秘密", "utf8");

  const registry = createToolRegistry(
    createFileTools({ rootDirectory: root, allowedPaths: () => [outside] }),
  );
  const read = await registry.invoke("read_file", context, { path: join(outside, "source.ts") });
  assert.equal(read.ok, true);
  assert.match(read.text, /outside = 1/);
  assert.match(read.text, /source\.ts/);

  const blocked = await registry.invoke("read_file", context, { path: join(other, "secret.txt") });
  assert.equal(blocked.ok, false);
  assert.match(blocked.text, /路径越界/);
});

test("文件工具：读目录会被提示改用 list_directory", async () => {
  const root = createWorkspace();
  const registry = registryWithFiles(root);
  const outcome = await registry.invoke("read_file", context, { path: "src" });
  assert.equal(outcome.ok, false);
  assert.match(outcome.text, /这是一个目录/);
});

test("git 工具：非仓库时返回人话错误", async () => {
  const root = createWorkspace();
  const registry = createToolRegistry(createGitTools({ rootDirectory: root }));
  const status = await registry.invoke("git_status", context, {});
  assert.equal(status.ok, false);
  assert.match(status.text, /工具执行失败/);
  assert.doesNotMatch(status.text, /at Object|\.ts:\d+/);
});

test("git 工具：能看状态与差异", async () => {
  const root = createWorkspace();
  const git = (...args: string[]): string =>
    execFileSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=测试", ...args], {
      cwd: root,
      encoding: "utf8",
    });
  git("init");
  git("add", ".");
  git("commit", "-m", "初始提交");
  const registry = createToolRegistry(createGitTools({ rootDirectory: root }));

  const status = await registry.invoke("git_status", context, {});
  assert.equal(status.ok, true);
  assert.match(status.text, /## /);

  writeFileSync(join(root, "说明.md"), "这是工作区说明的第二版。", "utf8");
  const diff = await registry.invoke("git_diff", context, {});
  assert.equal(diff.ok, true);
  assert.match(diff.text, /第二版/);

  const single = await registry.invoke("git_diff", context, { path: "说明.md" });
  assert.equal(single.ok, true);
  assert.match(single.text, /第二版/);

  const traversal = await registry.invoke("git_diff", context, { path: "../outside" });
  assert.equal(traversal.ok, false);
  assert.match(traversal.text, /路径越界/);
});
