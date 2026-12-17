import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { accessOfTool, presetAllows } from "../src/tool/access.ts";
import { createApprovalRuleStore } from "../src/tool/approval-rules.ts";
import { isReadOnlyShellCommand, isolationStatus, sandboxEnvironment } from "../src/tool/exec-policy.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createPreferencesStore } from "../src/server/preferences.ts";

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-permission-"));
  const uiState = join(root, "ui_state");
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  const preferences = createPreferencesStore(join(uiState, "preferences.json"), {
    characterDirectory: join(uiState, "character-preferences"),
  });
  const rules = createApprovalRuleStore(join(uiState, "approval-rules.json"));
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 09:00:00"),
    workspaceDirectory: workspace,
    preferences,
    approvalRules: rules,
    approvalAuditPath: join(uiState, "approvals", "audit.jsonl"),
    blockingApprovals: true,
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  return { root, workspace, uiState, preferences, rules, host };
}

test("权限分类：只读/执行/写入各归位，未知工具按写入处理", () => {
  assert.equal(accessOfTool("read_file"), "read");
  assert.equal(accessOfTool("execute_command"), "execute");
  assert.equal(accessOfTool("write_file"), "write");
  assert.equal(accessOfTool("some_future_tool"), "write");
  // 合并工具按 action 判定：只读分支不能因为同一个工具里有写动作被整条拦掉
  assert.equal(accessOfTool("goal", { action: "list" }), "read");
  assert.equal(accessOfTool("goal", { action: "add" }), "write");
  assert.equal(accessOfTool("background_task", { action: "output" }), "read");
  assert.equal(accessOfTool("background_task", { action: "start" }), "execute");
  assert.equal(accessOfTool("git_branch", { action: "list" }), "read");
  assert.equal(accessOfTool("git_branch", { action: "delete" }), "write");
  assert.equal(accessOfTool("mcp", { action: "list" }), "read");
  assert.equal(accessOfTool("mcp", { action: "add" }), "write");
  assert.equal(presetAllows("read-only", "read"), true);
  assert.equal(presetAllows("read-only", "write"), false);
  assert.equal(presetAllows("read-only", "execute"), false);
  assert.equal(presetAllows("workspace-write", "execute"), true);
  assert.equal(presetAllows("danger", "write"), true);
});

test("只读命令判定：列举类与只读管道放行，带写入/串联的不放行", () => {
  for (const command of [
    "dir",
    "dir C:\\repo /B",
    "git status --short",
    "git log --oneline -3",
    "cd /d C:\\repo && git status --short",
    "Get-ChildItem -Force",
    "dir | findstr x",
    "Get-ChildItem -Force | Select-String composer",
    "git log --oneline -3 | Select-String fix",
  ]) {
    assert.equal(isReadOnlyShellCommand(command), true, command);
  }
  for (const command of [
    "type nul > a.txt",
    "dir & del a.txt",
    "dir | del a.txt",
    "dir | findstr x > a.txt",
    "dir ; del a.txt",
    "git diff --output=a.patch",
    "git branch -D main",
    "npm test",
    "echo hi",
    "cd /d C:\\x && del y",
  ]) {
    assert.equal(isReadOnlyShellCommand(command), false, command);
  }
});

test("只读命令免审批：dir 直接执行，不产生审批项也不落审批审计", async () => {
  const { host, workspace, uiState } = createFixture();
  const listed = await host.tools.invoke("甲", "execute_command", { command: "dir" });
  assert.equal(listed.ok, true);
  assert.doesNotMatch(listed.text, /已提交审批|代批/, "免审批命令的结果里不该出现审批话术");
  assert.equal(host.approvals.list().length, 0, "免审批命令不应产生任何审批项");
  const auditPath = join(uiState, "approvals", "audit.jsonl");
  const auditText = existsSync(auditPath) ? readFileSync(auditPath, "utf8").trim() : "";
  assert.equal(auditText, "", "免审批命令不应写审批审计");

  const write = host.tools.invoke("甲", "execute_command", {
    command: `type nul > ${join(workspace, "probe.txt")}`,
  });
  await new Promise((resolve) => setImmediate(resolve));
  const pending = host.approvals.list("pending");
  assert.equal(pending.length, 1, "重定向写入仍要审批");
  await host.approvals.approve(pending[0].id, "用户");
  assert.equal((await write).ok, true);
});

test("权限预设：read-only 拒绝写与执行，workspace-write 放行", async () => {
  const { host, preferences, workspace } = createFixture();
  preferences.update({ permissionPreset: "read-only" });
  const deniedWrite = await host.tools.invoke("甲", "write_file", { path: "a.txt", content: "x" });
  assert.equal(deniedWrite.ok, false);
  assert.match(deniedWrite.text, /权限预设 read-only/);
  assert.match(deniedWrite.text, /request_escalation/);
  assert.equal(existsSync(join(workspace, "a.txt")), false);

  const deniedCommand = await host.tools.invoke("甲", "execute_command", { command: "dir" });
  assert.equal(deniedCommand.ok, false);
  assert.match(deniedCommand.text, /执行命令/);

  preferences.update({ permissionPreset: "workspace-write" });
  const allowed = host.tools.invoke("甲", "write_file", { path: "a.txt", content: "x" });
  await new Promise((resolve) => setImmediate(resolve));
  const allowedPending = host.approvals.list("pending");
  assert.equal(allowedPending.length, 1);
  await host.approvals.approve(allowedPending[0].id, "用户");
  assert.match((await allowed).text, /已写入/);
});

test("一次性提权：被拦下后提交审批，批准后执行一次且不落规则", async () => {
  const { host, preferences, workspace, rules } = createFixture();
  preferences.update({ permissionPreset: "read-only" });
  const escalation = host.tools.invoke("甲", "request_escalation", {
    toolName: "write_file",
    arguments: JSON.stringify({ path: "a.txt", content: "提权写入" }),
    reason: "用户明确要求写文件",
  }, undefined, undefined, "call-escalation-1");
  await new Promise((resolve) => setImmediate(resolve));
  const pending = host.approvals.list("pending");
  assert.equal(pending.length, 1);
  assert.match(pending[0].summary, /一次性提权/);
  assert.equal(pending[0].callId, "call-escalation-1");
  assert.equal(pending[0].reason, "用户明确要求写文件");
  await host.approvals.approve(pending[0].id, "user");
  assert.equal((await escalation).ok, true);
  assert.equal(readFileSync(join(workspace, "a.txt"), "utf8"), "提权写入");
  assert.equal(rules.list().length, 0, "提权不应写规则");
});

test("Always allow：规则命中直接执行，撤销后重新回到待批", async () => {
  const { host, preferences, workspace, rules } = createFixture();
  preferences.update({ permissionPreset: "workspace-write" });
  const rule = rules.add({ toolName: "write_file", pathPrefix: "a.txt", hours: 24 }, new Date().toISOString());
  const first = await host.tools.invoke("甲", "write_file", { path: "a.txt", content: "规则放行" });
  assert.match(first.text, /已写入/);
  assert.equal(readFileSync(join(workspace, "a.txt"), "utf8"), "规则放行");

  assert.equal(rules.revoke(rule.id), true);
  const second = host.tools.invoke("甲", "write_file", { path: "a.txt", content: "第二版" });
  await new Promise((resolve) => setImmediate(resolve));
  const secondPending = host.approvals.list("pending");
  assert.equal(secondPending.length, 1);
  await host.approvals.approve(secondPending[0].id, "用户");
  assert.match((await second).text, /已写入/);
});

test("审批审计：提交/批准/结果都落 JSONL，待批仍不恢复", async () => {
  const { host, workspace, uiState } = createFixture();
  const auditPath = join(uiState, "approvals", "audit.jsonl");
  const submitted = host.tools.invoke("甲", "write_file", { path: "b.txt", content: "审计" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(existsSync(auditPath), true, "提交即写审计");
  const before = host.approvals.list("pending");
  assert.equal(before.length, 1);
  await host.approvals.approve(before[0].id, "用户");
  assert.match((await submitted).text, /已写入/);
  assert.equal(readFileSync(join(workspace, "b.txt"), "utf8"), "审计");

  const events = readFileSync(auditPath, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as { event: string; toolName: string; approver?: string });
  assert.deepEqual(events.map((entry) => entry.event), ["submitted", "approved", "result"]);
  assert.equal(events[0].toolName, "write_file");
  assert.equal(events[1].approver, "用户");
  assert.equal(host.approvals.list("pending").length, 0);
});

test("重复提交同一动作：合并成一条待批，只执行一次", async () => {
  const { host, workspace } = createFixture();
  const first = host.tools.invoke("甲", "write_file", { path: "dup.txt", content: "同一份内容" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(host.approvals.list("pending").length, 1);

  // 模型以为没成功又调了一次：不能再排一条审批，也不能在批准后执行两遍。
  const second = await host.tools.invoke("甲", "write_file", { path: "dup.txt", content: "同一份内容" });
  assert.match(second.text, /已在等待审批/);
  assert.match(second.text, /不要再调用同一个工具/);
  assert.equal(host.approvals.list("pending").length, 1);
  assert.equal(existsSync(join(workspace, "dup.txt")), false, "批准前不落盘");

  await host.approvals.approve(host.approvals.list("pending")[0].id, "用户");
  assert.match((await first).text, /已写入/);
  assert.equal(readFileSync(join(workspace, "dup.txt"), "utf8"), "同一份内容");
  assert.equal(host.approvals.list("pending").length, 0);
});

test("工具参数 _why：只给审批卡看，不传给工具本身", async () => {
  const { host, workspace } = createFixture();
  const outcome = host.tools.invoke("甲", "write_file", {
    path: "why.txt",
    content: "内容",
    _why: "用户要求写这个文件",
  });
  await new Promise((resolve) => setImmediate(resolve));
  const pending = host.approvals.list("pending");
  assert.equal(pending.length, 1, "不能因为多一个 _why 报参数错误");
  await host.approvals.approve(pending[0].id, "用户");
  assert.match((await outcome).text, /已写入/);
  assert.equal(readFileSync(join(workspace, "why.txt"), "utf8"), "内容");
});

test("阻塞写入：批准后结果回到原 tool result，不再写审批结果消息", async () => {
  const { host, workspace } = createFixture();
  const beforeTurn = host.lastTurnOf("甲");
  const running = host.tools.invoke("甲", "write_file", { path: "blocking.txt", content: "阻塞写入" });
  await new Promise((resolve) => setImmediate(resolve));
  const pending = host.approvals.list("pending");
  assert.equal(pending.length, 1);
  await host.approve(pending[0].id, "用户");
  const outcome = await running;
  assert.equal(outcome.ok, true);
  assert.equal(readFileSync(join(workspace, "blocking.txt"), "utf8"), "阻塞写入");
  const history = host.experienceOf("甲").history();
  assert.equal(
    history.some((message) => message.role === "assistant" && message.text.includes("[审批结果]")),
    false,
    "阻塞链的结果应回 tool result，不再追加审批结果消息",
  );
  assert.equal(host.lastTurnOf("甲"), beforeTurn, "不应因为批准而额外唤醒一轮");
});

test("审批驳回：决定和用户回复写回角色历史，角色能据此换方案", async () => {
  const { host } = createFixture();
  host.recordApprovalFeedback({
    characterName: "甲",
    action: "reject",
    entries: [
      { toolName: "patch_file", summary: "写入 src/index.html（100 字符）" },
      { toolName: "execute_command", summary: "执行命令：npm test" },
    ],
    note: "先不要动主仓库，改用插件方案",
  });
  const history = host.experienceOf("甲").history();
  const feedback = [...history].reverse().find((message) => message.text.includes("【审批驳回】"));
  assert.ok(feedback, "应写入一条审批反馈");
  assert.equal(feedback.role, "user");
  assert.equal(feedback.hidden, true, "审批回执只进模型上下文，不进聊天界面");
  assert.match(feedback.text, /共 2 项/);
  assert.match(feedback.text, /patch_file/);
  assert.match(feedback.text, /用户回复：先不要动主仓库，改用插件方案/);
});

test("重置角色：只保留名字和默认提示词", async () => {
  const { root, uiState, preferences, host, workspace } = createFixture();
  await host.chat.send({ name: "甲", text: "你好" });
  assert.ok(host.experienceOf("甲").history().length > 0, "先有历史才谈得上重置");
  assert.equal(preferences.update({ permissionPreset: "read-only", allowedPaths: [workspace] }, "甲").ok, true);
  host.scheduler.add({ characterName: "甲", label: "提醒", timestamps: ["2026-12-20 10:00:00"] });
  assert.equal(host.scheduler.list("甲").length, 1);

  const outcome = host.resetCharacter("甲");
  assert.equal(outcome.ok, true, outcome.error);
  assert.equal(host.experienceOf("甲").history().length, 0, "历史清空");
  assert.equal(host.scheduler.list("甲").length, 0, "时策任务取消");
  assert.equal(existsSync(join(uiState, "character-preferences", "甲.json")), false, "权限偏好清空");

  const config = JSON.parse(readFileSync(join(root, "characters", "甲", "config.json"), "utf8")) as {
    identity: { system_prompt: string; title?: string; traits?: string };
  };
  assert.equal(config.identity.system_prompt, "你是甲。");
  assert.equal(config.identity.title, undefined);
  assert.equal(config.identity.traits, undefined);
  assert.equal(existsSync(join(root, "characters", "甲", "history.json")), false, "历史文件被重建为空");

  assert.equal(host.resetCharacter("../escape").ok, false);
  assert.equal(host.resetCharacter("不存在").ok, false);
});

test("路径白名单：白名单目录可读可写，写入仍需审批", async () => {
  const { host, preferences, workspace } = createFixture();
  const outside = mkdtempSync(join(tmpdir(), "jardias3-whitelist-host-"));
  writeFileSync(join(outside, "source.ts"), "export const x = 1;\n", "utf8");
  const outsideFile = join(outside, "source.ts");
  assert.equal(preferences.update({ allowedPaths: [outside] }, "甲").ok, true);

  const read = await host.tools.invoke("甲", "read_file", { path: outsideFile });
  assert.equal(read.ok, true);
  assert.match(read.text, /export const x = 1/);

  const write = host.tools.invoke("甲", "write_file", { path: outsideFile, content: "export const x = 2;\n" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(readFileSync(outsideFile, "utf8"), "export const x = 1;\n", "批准前不落盘");
  const pending = host.approvals.list("pending");
  assert.equal(pending.length, 1);
  await host.approvals.approve(pending[0].id, "用户");
  assert.match((await write).text, /已写入/);
  assert.equal(readFileSync(outsideFile, "utf8"), "export const x = 2;\n");

  // 回归：patch_file 也必须走白名单，不能只放行 write_file。
  const patched = host.tools.invoke("甲", "patch_file", {
    path: outsideFile,
    old_text: "x = 2",
    new_text: "x = 3",
  });
  await new Promise((resolve) => setImmediate(resolve));
  const patchPending = host.approvals.list("pending");
  assert.equal(patchPending.length, 1);
  await host.approvals.approve(patchPending[0].id, "用户");
  assert.match((await patched).text, /已写入/);
  assert.equal(readFileSync(outsideFile, "utf8"), "export const x = 3;\n");
  // 白名单文件的快照仍然落在工作区 .snapshots，文件名用哈希避免盘符冒号。
  const snapshots = readdirSync(join(workspace, ".snapshots"));
  assert.ok(snapshots.some((name) => name.includes("-abs-")), snapshots.join(","));

  // 角色自己能知道白名单存在
  assert.match(host.systemPromptOf("甲"), /额外可访问目录/);
  assert.match(host.systemPromptOf("甲"), /whitelist-host/);
});

test("路径白名单：未列入白名单的目录照样越界", async () => {
  const { host, preferences } = createFixture();
  const outside = mkdtempSync(join(tmpdir(), "jardias3-whitelist-only-"));
  const other = mkdtempSync(join(tmpdir(), "jardias3-whitelist-other-"));
  writeFileSync(join(other, "secret.txt"), "秘密", "utf8");
  assert.equal(preferences.update({ allowedPaths: [outside] }, "甲").ok, true);
  const blocked = await host.tools.invoke("甲", "read_file", { path: join(other, "secret.txt") });
  assert.equal(blocked.ok, false);
  assert.match(blocked.text, /路径越界/);
});

test("提问卡：选项问题等待回答，回答作为工具结果返回", async () => {
  const { host } = createFixture();
  const running = host.tools.invoke("甲", "ask_user", {
    question: "选哪个？",
    options: ["A", "B"],
    timeoutSeconds: 5,
  });
  await new Promise((resolve) => setImmediate(resolve));
  const pending = host.questions.list();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].question, "选哪个？");
  assert.deepEqual(pending[0].options, ["A", "B"]);
  assert.equal(host.questions.answer(pending[0].id, "A").ok, true);
  const outcome = await running;
  assert.equal(outcome.ok, true);
  assert.match(outcome.text, /用户回答：A/);
  assert.equal(host.questions.list().length, 0);
});

test("提问卡：超时按未回答返回，取消会收尾", async () => {
  // 提问的超时计时器是 unref 的；测试里没有别的句柄时，事件循环会先退出。
  const keepAlive = setTimeout(() => undefined, 200);
  const { host } = createFixture();
  const timedOut = await host.tools.invoke("甲", "ask_user", { question: "还在吗", timeoutSeconds: 0.05 });
  assert.equal(timedOut.ok, false);
  assert.match(timedOut.text, /未在 0\.05 秒内回答/);

  const running = host.tools.invoke("甲", "ask_user", { question: "继续吗", timeoutSeconds: 5 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(host.questions.cancelFor("甲", "用户点了停止"), 1);
  const cancelled = await running;
  assert.equal(cancelled.ok, false);
  assert.match(cancelled.text, /取消/);
  assert.equal(host.questions.list().length, 0);
  clearTimeout(keepAlive);
});

test("命令策略：环境变量白名单去掉密钥，并明确报告未隔离", async () => {
  const environment = { PATH: "C:/bin", MINIMAX_API_KEY: "sk-secret", HOME: "C:/Users/x" };
  assert.deepEqual(sandboxEnvironment(environment, "workspace-write"), { PATH: "C:/bin", HOME: "C:/Users/x" });
  assert.deepEqual(sandboxEnvironment(environment, "danger"), environment);
  assert.equal(isolationStatus().isolated, false);
  assert.match(isolationStatus().reason, /未启用进程隔离/);

  const { host } = createFixture();
  const running = host.tools.invoke("甲", "execute_command", { command: 'node -e "console.log(1)"' });
  await new Promise((resolve) => setImmediate(resolve));
  const pending = host.approvals.list("pending");
  assert.equal(pending.length, 1);
  await host.approvals.approve(pending[0].id, "用户");
  const outcome = await running;
  assert.match(outcome.text, /未启用进程隔离/);
});
