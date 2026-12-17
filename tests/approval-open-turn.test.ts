import assert from "node:assert/strict";
import { test } from "node:test";
import { createApprovalGateway } from "../src/tool/approval.ts";

function request() {
  return {
    characterName: "甲",
    toolName: "write_file",
    summary: "写入 a.txt",
    execute: async () => ({ ok: true, text: "ok" }),
  };
}

test("审批 open-turn：回合一关闭就拒绝提交，开启后正常登记", () => {
  let open = false;
  const approvals = createApprovalGateway({ isTurnOpen: () => open });
  assert.throws(() => approvals.submit(request(), "2026-12-13 00:00:00"), /open turn/);
  open = true;
  const record = approvals.submit(request(), "2026-12-13 00:00:00");
  assert.equal(record.status, "pending");
  assert.equal(approvals.list("pending").length, 1);
});
