import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

function createFixture() {
  const repository = mkdtempSync(join(tmpdir(), "jardias3-patch-"));
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: repository, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git(["init", "-b", "main"]);
  writeFileSync(join(repository, "a.txt"), "alpha\nbeta\n", "utf8");
  writeFileSync(join(repository, "dup.txt"), "x\nx\n", "utf8");
  mkdirSync(join(repository, "tests"), { recursive: true });
  writeFileSync(join(repository, "tests", "ok.test.js"), 'import { test } from "node:test";\ntest("通过", () => {});\n', "utf8");
  git(["add", "-A"]);
  git(["-c", "user.name=测试", "-c", "user.email=test@local", "commit", "-m", "初始"]);
  const root = mkdtempSync(join(tmpdir(), "jardias3-patch-data-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 13:00:00"),
    workspaceDirectory: repository,
    repositoryRoot: repository,
    delegatedApproval: true,
  });
  host.createCharacter({ name: "补丁角色", systemPrompt: "你是补丁角色。" });
  return { repository, root, host, git };
}

test("精确补丁：唯一原文替换成功，多义原文拒绝", async () => {
  const { repository, host } = createFixture();
  const patched = await host.tools.invoke("补丁角色", "patch_file", {
    path: "a.txt",
    old_text: "beta",
    new_text: "gamma",
  });
  assert.equal(patched.ok, true, patched.text);
  assert.equal(readFileSync(join(repository, "a.txt"), "utf8"), "alpha\ngamma\n");

  const ambiguous = await host.tools.invoke("补丁角色", "patch_file", {
    path: "dup.txt",
    old_text: "x",
    new_text: "y",
  });
  assert.equal(ambiguous.ok, false);
  assert.match(ambiguous.text, /出现了 2 次/);
});

test("单文件测试：run_tests 的 pattern 可以只跑一个文件", async () => {
  const { host } = createFixture();
  const outcome = await host.tools.invoke("补丁角色", "run_tests", { pattern: "tests/ok.test.js" });
  assert.equal(outcome.ok, true, outcome.text);
  assert.match(outcome.text, /测试通过 1 项/);
});

test("分支工具：列出、切换失败、删除当前分支失败", async () => {
  const { host } = createFixture();
  const listed = await host.tools.invoke("补丁角色", "git_branch", { action: "list" });
  assert.match(listed.text, /main/);

  const missing = await host.tools.invoke("补丁角色", "git_branch", { action: "switch", branch: "no-such-branch" });
  assert.match(missing.text, /已提交审批/);
  const missingId = /approval-\d+/.exec(missing.text)?.[0] ?? "";
  const switched = (await host.approve(missingId, "测试")) as { result?: { ok: boolean; text?: string } };
  assert.equal(switched.result?.ok, false, switched.result?.text);

  const current = await host.tools.invoke("补丁角色", "git_branch", { action: "delete", branch: "main" });
  assert.match(current.text, /已提交审批/);
  const currentId = /approval-\d+/.exec(current.text)?.[0] ?? "";
  const deleted = (await host.approve(currentId, "测试")) as { result?: { ok: boolean; text?: string } };
  assert.equal(deleted.result?.ok, false, deleted.result?.text);
});




test("git log / blame：能看提交历史与行归属", async () => {
  const { host } = createFixture();
  const log = await host.tools.invoke("补丁角色", "git_log", {});
  assert.match(log.text, /初始/);
  const blame = await host.tools.invoke("补丁角色", "git_blame", { path: "a.txt", start: 1, end: 2 });
  assert.match(blame.text, /alpha/);
});
