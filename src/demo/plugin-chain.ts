/**
 * 插件串联指令验收：完全按 DSH 的方式加载插件（apply + tools.register + execute），
 * 在全新进程里跑四条串联指令。
 *
 * 用法：npm run plugin:chain
 */

import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSystemClock } from "../common/clock.ts";
import { DEFAULT_POLICY } from "../data-shape/config.ts";
import { createCharacterHost } from "../server/host.ts";
import { characterRuntimePathOf } from "../character/character-paths.ts";

interface RegisteredTool {
  name: string;
  execute(args: unknown, exec: unknown): Promise<{ text?: string }>;
}

const root = mkdtempSync(join(tmpdir(), "jardias3-plugin-chain-"));
const workspace = join(root, "workspace");
const clock = createSystemClock();

const host = createCharacterHost({
  rootDirectory: root,
  policy: DEFAULT_POLICY,
  ipu: await (async () => {
    const { loadIPUConfig, createIPUFromConfig } = await import("../config/ipu-config.ts");
    const { createEchoIPU } = await import("../ipu/echo-ipu.ts");
    const config = loadIPUConfig(join(process.cwd(), "ipu_config.json"));
    const bundle = createIPUFromConfig(config, {}, process.env);
    return bundle.ipu ?? createEchoIPU();
  })(),
  clock,
  workspaceDirectory: workspace,
  runtime: { provider: "deepseek", ipu: "v4-flash", model: "deepseek-v4-flash" },
  catalog: [
    {
      provider: "deepseek",
      ipus: [
        { name: "v4-flash", model: "deepseek-v4-flash", caps: ["text", "tool_call"] },
        { name: "v4-pro", model: "deepseek-v4-pro", caps: ["text", "thinking"] },
      ],
    },
  ],
  ipuConfig: (await import("../config/ipu-config.ts")).loadIPUConfig(join(process.cwd(), "ipu_config.json")),
  environment: process.env,
});

host.createCharacter({ name: "佳递叶思", systemPrompt: "你是佳递叶思，简单直接。" });

// @ts-expect-error 插件是纯 JS，没有类型声明
const module = await import("../../dsh-plugin/index.js");
const tools: RegisteredTool[] = [];
module.apply(
  { tools: { register(tool: RegisteredTool) { tools.push(tool); return () => undefined; } } },
  { rootDirectory: root, workspaceDirectory: workspace, catchUp: false, startScheduler: true },
);
const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
  const tool = tools.find((item) => item.name === name);
  if (!tool) throw new Error(`插件没有注册 ${name}`);
  const value = await tool.execute(args, { signal: AbortSignal.timeout(300_000) });
  return String(value?.text ?? "");
};
const results: Array<{ name: string; ok: boolean; detail: string }> = [];
const record = (name: string, ok: boolean, detail: string) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "✔" : "✘"} ${name} —— ${detail}`);
};

// 指令 1：建角色 + 跨角色讨论 + 汇报
const discuss = await call("jardias_chat", {
  character: "佳递叶思",
  message: "你创建一个角色「思源」，身份是哲学思辨者。跟它讨论【价值的本质是什么】，只往返一轮就停下向我汇报。",
});
record("建角色并跨角色讨论", existsSync(join(root, "思源")) && discuss.length > 30, discuss.slice(0, 60));

// 指令 2：归档 + 回忆
const history = host.reader.history("佳递叶思");
const first = history[0].time;
const last = history[history.length - 1].time;
const archived = await call("jardias_summarize", {
  character: "佳递叶思",
  time_ranges: [[first, last]],
});
record("总结成时间线摘要", archived.startsWith("[OK] 已总结"), archived.split("\n")[0]);

const archivedTopic = await call("jardias_archive_topic", {
  character: "佳递叶思",
  topic_label: "价值本质讨论",
  start: first,
  end: last,
});
record("话题归档", archivedTopic.includes("已归档"), archivedTopic.split("\n")[0]);

const recalled = await call("jardias_recall_topic", { character: "佳递叶思", topic_label: "价值本质讨论" });
record("按话题召回", recalled.includes("[话题回想]"), recalled.split("\n")[0]);

// 指令 3：时策（8 秒后一次）
const target = Date.now() + 8_000;
const scheduled = await call("jardias_call_tool", {
  character: "佳递叶思",
  tool: "shice_schedule_add",
  arguments: { timestamps: [target], message: "提醒用户喝水" },
});
record("注册时策", scheduled.includes("已注册 1 个时间点"), scheduled.split("\n").join(" / "));

await new Promise((resolve) => setTimeout(resolve, 12_000));
const afterSchedule = host.reader.history("佳递叶思");
const triggered = afterSchedule.some((message) => message.text.includes("【时策任务触发"));
record("时策到点触发", triggered, `历史 ${afterSchedule.length} 条`);

// 指令 4：自我手术（换智能基元）
const runtime = await call("jardias_call_tool", {
  character: "佳递叶思",
  tool: "update_runtime",
  arguments: { ipu: "v4-pro" },
});
const runtimeFile = JSON.parse(readFileSync(characterRuntimePathOf(join(root, "佳递叶思"), "runtime.json"), "utf8"));
record("换智能基元", runtimeFile.ipu === "v4-pro", runtime.split("\n")[0]);

host.scheduler.stop();
const failed = results.filter((item) => !item.ok);
console.log(`\n汇总：${results.length - failed.length}/${results.length} 通过`);
if (failed.length > 0) process.exitCode = 1;



