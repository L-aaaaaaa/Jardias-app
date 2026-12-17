import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { looksLikeClockCommand } from "../src/tool/write-tools.ts";

function createHost() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-approve-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
    // 这组测试验证的是非阻塞 pending 路径；blocking 路径由 permission-approval 覆盖。
    blockingApprovals: false,
  });
  host.createCharacter({ name: "审批测试", systemPrompt: "你是审批测试角色。" });
  return { root, host };
}

test("时间命令识别：只读时间查询不再走审批", () => {
  for (const command of ["date", "time", "date /t", "time /t", "echo %date%", "Get-Date", "(Get-Date).ToString()"]) {
    assert.equal(looksLikeClockCommand(command), true, `${command} 应识别为时间命令`);
  }
  for (const command of ["dir", "echo hello", "git status"]) {
    assert.equal(looksLikeClockCommand(command), false, `${command} 不应识别为时间命令`);
  }
});

test("时间命令：直接回时间，不产生审批项", async () => {
  const { host } = createHost();
  const outcome = await host.tools.invoke("审批测试", "execute_command", { command: "date" });
  assert.equal(outcome.ok, false);
  assert.match(outcome.text, /当前时间是/);
  assert.equal(host.approvals.list("pending").length, 0);
});

test("审批通过后有后续：结果作为隐藏 user 消息回到角色历史", async () => {
  const { root, host } = createHost();
  const submitted = await host.tools.invoke("审批测试", "write_file", { path: "a.txt", content: "审批后写入" });
  assert.match(submitted.text, /已提交审批/);
  const pending = host.approvals.list("pending");
  assert.equal(pending.length, 1);

  await host.approve(pending[0].id, "user");
  assert.equal(readFileSync(join(root, "workspace", "a.txt"), "utf8"), "审批后写入");

  const history = host.experienceOf("审批测试").history();
  assert.ok(
    history.some((message) => message.role === "user" && message.hidden === true && message.text.includes("【审批结果】")),
    "结果应作为隐藏 user 消息回到历史，并明确标记为审批继续",
  );
  assert.equal(host.approvals.list("pending").length, 0);
});

test("审批通过后自动续跑：角色接着处理批准结果，不用等用户再发一条", async () => {
  const { host } = createHost();
  const submitted = await host.tools.invoke("审批测试", "write_file", { path: "b.txt", content: "自动续跑" });
  assert.match(submitted.text, /已提交审批/);
  const pending = host.approvals.list("pending");
  assert.equal(pending.length, 1);

  await host.approve(pending[0].id, "user");

  // 续跑是后台定时器触发的（防抖 250ms），这里轮询等它落地。
  const deadline = Date.now() + 3000;
  let followedUp = false;
  while (Date.now() < deadline) {
    const history = host.experienceOf("审批测试").history();
    const approvalIndex = history.findIndex((message) => message.text.includes("【审批结果】"));
    if (
      approvalIndex >= 0 &&
      history.slice(approvalIndex + 1).some((message) => message.role === "assistant" && !message.text.includes("【审批结果】"))
    ) {
      followedUp = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(followedUp, true, "批准后应自动跑一轮，把结果交给模型处理");
});
