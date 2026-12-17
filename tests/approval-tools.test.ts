import assert from "node:assert/strict";
import { test } from "node:test";
import { createApprovalGateway } from "../src/tool/approval.ts";

/**
 * 审批网关的等待原语（submitAndWait / hasWaiter / cancelFor）单测。
 *
 * 只测网关本身，不碰工具与文件系统：write_file 的工具级用例仍在
 * tests/permission-approval.test.ts，等它迁移到阻塞路径后再改那边。
 */

/** 等待原语的最小夹具：一条 pending 审批 + 一个 waiter。 */
function submitSample(approvals: ReturnType<typeof createApprovalGateway>, summary = "写入 x.txt（3 字符）") {
  return approvals.submitAndWait(
    {
      characterName: "测试角色",
      toolName: "write_file",
      summary,
      execute: async () => ({ ok: true, text: `已写入 ${summary}` }),
    },
    "2026-12-08 09:00:00",
  );
}

test("等待原语：批准后 wait resolve 成 approved 且带 result，hasWaiter 归零", async () => {
  const approvals = createApprovalGateway();
  const { record, wait } = submitSample(approvals);
  assert.equal(approvals.hasWaiter(record.id), true, "提交后应有等待者");

  const settled = await approvals.approve(record.id, "user");
  assert.equal(settled.status, "approved");
  assert.equal(approvals.hasWaiter(record.id), false, "批准后等待者应被清掉");

  const resolved = await wait;
  assert.equal(resolved.status, "approved");
  assert.equal(resolved.result?.ok, true);
  assert.match(resolved.result?.text ?? "", /已写入/);
});

test("等待原语：驳回后 wait resolve 成 rejected 并带原因", async () => {
  const approvals = createApprovalGateway();
  const { record, wait } = submitSample(approvals);
  const rejected = approvals.reject(record.id, "user", "不要写这个文件");
  assert.equal(rejected.status, "rejected");
  assert.equal(approvals.hasWaiter(record.id), false);

  const resolved = await wait;
  assert.equal(resolved.status, "rejected");
  assert.equal(resolved.rejectionReason, "不要写这个文件");
});

test("等待原语：cancelFor 让等待者拿到 cancelled，不会永久挂住", async () => {
  const approvals = createApprovalGateway();
  const { record, wait } = submitSample(approvals);
  assert.equal(approvals.cancelFor("测试角色", "回合被用户停止"), 1);
  assert.equal(approvals.hasWaiter(record.id), false);

  const resolved = await wait;
  assert.equal(resolved.status, "cancelled");
  assert.match(resolved.rejectionReason ?? "", /回合被用户停止/);
  // 别的角色不受影响
  assert.equal(approvals.cancelFor("另一个角色"), 0);
});

test("等待原语：超时按驳回处理，wait 仍会 resolve", async () => {
  // 网关的超时定时器是 unref 的：测试进程没有别的句柄时事件循环会先退出，
  // 断言就变成 "Promise resolution is still pending"。这里挂一个 ref 的
  // 定时器把事件循环撑住，结束时清掉。
  const keepAlive = setTimeout(() => undefined, 200);
  try {
    const approvals = createApprovalGateway({ waitTimeoutSeconds: 0.05 });
    const { record, wait } = submitSample(approvals);
    const resolved = await wait;
    assert.equal(resolved.status, "rejected");
    assert.match(resolved.rejectionReason ?? "", /按驳回处理/);
    assert.equal(approvals.hasWaiter(record.id), false);
    assert.equal(approvals.list("pending").length, 0);
  } finally {
    clearTimeout(keepAlive);
  }
});

test("等待原语：去重时第二个调用者不挂 waiter，批准后只执行一次", async () => {
  let executions = 0;
  const approvals = createApprovalGateway();
  const first = submitSample(approvals);
  const second = approvals.submitAndWait(
    {
      characterName: "测试角色",
      toolName: "write_file",
      summary: "写入 x.txt（3 字符）",
      execute: async () => {
        executions += 1;
        return { ok: true, text: "已写入" };
      },
    },
    "2026-12-08 09:00:00",
  );
  assert.equal(second.record.deduped, true, "第二次应命中去重");
  assert.equal(second.record.id, first.record.id, "去重应合并到同一条审批");
  // 去重的 wait 是即时 Promise：不必等用户批准就已经 resolve。
  assert.equal((await second.wait).status, "pending");
  assert.equal(approvals.list("pending").length, 1, "不能多排一条审批");

  await approvals.approve(first.record.id, "user");
  assert.equal(executions, 0, "执行的是第一条的动作，第二条的 closure 不该跑");
  assert.equal((await first.wait).status, "approved");
});
