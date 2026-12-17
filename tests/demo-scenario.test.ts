import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { runScenario } from "../src/demo/scenario.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";

test("演示场景：读 → 写（审批前不落盘）→ 批准 → 监理通过", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-demo-root-"));
  const workspace = mkdtempSync(join(tmpdir(), "jardias3-demo-ws-"));
  const ipu = createFakeIPU([
    '```tool\n{"name":"read_file","arguments":{"path":"notes.md"}}\n```',
    "我看到了 notes.md 的内容。",
    '```tool\n{"name":"write_file","arguments":{"path":"notes.md","content":"# 笔记\\n\\n- 第一行\\n- 第二行（演示写入）\\n"}}\n```',
    "写入已提交审批，等批准后生效。",
    "结论：通过\n理由：改动最小\n汇总：可以交付",
  ]);
  const result = await runScenario({
    rootDirectory: root,
    workspaceDirectory: workspace,
    ipu,
    clock: createSteppingClock("2026-12-08 09:00:00"),
  });

  assert.equal(result.readReply, "我看到了 notes.md 的内容。");
  assert.equal(result.writeReply, "写入已提交审批，等批准后生效。");
  assert.equal(result.beforeApprove, "# 笔记\n\n- 第一行\n");
  assert.match(result.afterApprove, /第二行（演示写入）/);
  assert.match(result.approvalText, /已写入 notes\.md/);
  assert.equal(result.verdict.verdict, "通过");

  const notes = readFileSync(join(workspace, "notes.md"), "utf8");
  assert.match(notes, /第二行（演示写入）/);

});
