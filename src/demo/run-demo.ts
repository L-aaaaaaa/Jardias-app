/**
 * 端到端演示脚本：node src/demo/run-demo.ts
 *
 * 模型由脚本化假 ipu 扮演；工具循环、审批、监理、人格锁、身体登记都是真实代码。
 */

import { join } from "node:path";
import { createSystemClock } from "../common/clock.ts";
import { DEFAULT_POLICY } from "../data-shape/config.ts";
import { createFakeIPU } from "../ipu/fake-ipu.ts";
import { runScenario } from "./scenario.ts";

const ipu = createFakeIPU([
  '```tool\n{"name":"read_file","arguments":{"path":"notes.md"}}\n```',
  "我看到了 notes.md 的内容。",
  '```tool\n{"name":"write_file","arguments":{"path":"notes.md","content":"# 笔记\\n\\n- 第一行\\n- 第二行（演示写入）\\n"}}\n```',
  "写入已提交审批，等批准后生效。",
  "结论：通过\n理由：改动最小，只加了一行\n理由：写入走了审批\n汇总：可以交付",
]);

const result = await runScenario({
  rootDirectory: join(process.cwd(), "character_data"),
  workspaceDirectory: join(process.cwd(), "workspace", "demo"),
  ipu,
  clock: createSystemClock(),
  policy: DEFAULT_POLICY,
});

console.log("=== 1. 模型读文件（工具循环真实执行）===");
console.log("回复：", result.readReply);
console.log("\n=== 2. 模型写文件（进入审批，未落盘）===");
console.log("回复：", result.writeReply);
console.log("批准前：", JSON.stringify(result.beforeApprove));
console.log("\n=== 3. 批准后 ===");
console.log("结果：", result.approvalText);
console.log("批准后：", JSON.stringify(result.afterApprove));
console.log("\n=== 产物 ===");
console.log("角色目录：", join(process.cwd(), "character_data", result.characterName));
console.log("工作区：", join(process.cwd(), "workspace", "demo"));

